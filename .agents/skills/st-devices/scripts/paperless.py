#!/usr/bin/env python3
"""Household Paperless helper for the st-devices skill (standard library only).

Reads the deployment address from ~/.config/stapp/paperless-deployment.json, or
ST_PAPERLESS_URL. The private household instance signs the session in
automatically; nothing here stores or prints credentials. Output is JSON.

  paperless.py status
  paperless.py check FILE                       # is it a real PDF? size, pages
  paperless.py find "query" [--tag devices] [--limit 20]
  paperless.py get ID
  paperless.py text ID [--grep REGEX] [--context 1]   # OCR text with page numbers
  paperless.py upload FILE --title T --kind manual [--language en]
        [--correspondent synology.com] [--created YYYY-MM-DD] [--note TEXT]
  paperless.py note ID TEXT                     # add a Paperless note to a document
"""
import argparse
import hashlib
import http.cookiejar
import json
import mimetypes
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

TAG = "devices"
DOCUMENT_TYPES = {
    "manual": "Manual",
    "quick_start": "Quick start guide",
    "invoice": "Invoice",
    "warranty": "Warranty",
    "datasheet": "Datasheet",
    "other": "Device document",
}
MAX_UPLOAD = 200 * 1024 * 1024


def fail(message, code=1):
    print(json.dumps({"error": message}), file=sys.stderr)
    sys.exit(code)


def base_url():
    url = os.environ.get("ST_PAPERLESS_URL", "").strip()
    if not url:
        config = Path.home() / ".config/stapp/paperless-deployment.json"
        try:
            url = json.loads(config.read_text())["url"]
        except (OSError, ValueError, KeyError):
            fail(f"Paperless is not configured: set ST_PAPERLESS_URL or create {config}")
    if not url.startswith(("https://", "http://")):
        fail("Paperless URL must use http(s)")
    return url.rstrip("/")


class Paperless:
    def __init__(self):
        self.base = base_url()
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))
        try:
            with self.opener.open(self.base + "/dashboard", timeout=30):
                pass
        except (urllib.error.URLError, OSError) as error:
            fail(f"Paperless is unreachable at {self.base}: {error}")

    def request(self, route, *, query=None, data=None, method=None, content_type=None, raw=False):
        url = self.base + "/api/" + route
        if query:
            url += "?" + urllib.parse.urlencode(query, doseq=True)
        headers = {"Accept": "application/json; version=9"}
        if data is not None or method in {"POST", "PATCH", "PUT", "DELETE"}:
            csrf = next((c.value for c in self.cookies if c.name.endswith("csrftoken")), None)
            headers.update({"Origin": self.base, "Referer": self.base + "/dashboard"})
            if csrf:
                headers["X-CSRFToken"] = csrf
            if data is not None and content_type is None:
                data = json.dumps(data).encode()
                content_type = "application/json"
            if content_type:
                headers["Content-Type"] = content_type
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with self.opener.open(req, timeout=120) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            fail(f"Paperless {route} returned {error.code}: {error.read(600).decode(errors='replace')}")
        except (urllib.error.URLError, OSError) as error:
            fail(f"Paperless {route} failed: {error}")
        if raw:
            return body
        return json.loads(body) if body else None

    def rows(self, route, **query):
        page = 1
        while True:
            result = self.request(route, query={**query, "page_size": 100, "page": page})
            yield from result["results"]
            if not result.get("next"):
                return
            page += 1

    def named(self, route, name, create=True, **extra):
        """Find an object by exact (case-insensitive) name, creating it if needed."""
        for item in self.rows(route, name__iexact=name):
            if item["name"].lower() == name.lower():
                return item["id"]
        if not create:
            return None
        return self.request(route, data={"name": name, "matching_algorithm": 0, **extra}, method="POST")["id"]

    def names(self, route):
        return {item["id"]: item["name"] for item in self.rows(route)}


def summary(doc, tags=None, correspondents=None, types=None, base=None):
    return {
        "id": doc["id"],
        "title": doc["title"],
        "created": (doc.get("created") or "")[:10],
        "correspondent": (correspondents or {}).get(doc.get("correspondent"), doc.get("correspondent")),
        "document_type": (types or {}).get(doc.get("document_type"), doc.get("document_type")),
        "tags": [(tags or {}).get(t, t) for t in doc.get("tags", [])],
        "original_file_name": doc.get("original_file_name"),
        "url": f"{base}/documents/{doc['id']}/details" if base else None,
    }


def pdf_facts(path):
    data = path.read_bytes()
    if not data.startswith(b"%PDF-"):
        return {"pdf": False, "reason": "File does not start with %PDF- (an HTML page or a blocked download?)"}
    pages = len(re.findall(rb"/Type\s*/Page(?!s)", data))
    return {
        "pdf": True,
        "bytes": len(data),
        "pages_estimate": pages or None,
        "encrypted": b"/Encrypt" in data,
        "md5": hashlib.md5(data).hexdigest(),
    }


def cmd_status(api, args):
    tag = api.named("tags/", TAG, create=False)
    count = api.request("documents/", query={"tags__id__all": tag, "page_size": 1})["count"] if tag else 0
    print(json.dumps({"url": api.base, "tag": TAG, "tag_id": tag, "device_documents": count}, indent=2))


def cmd_check(_api, args):
    path = Path(args.file)
    if not path.is_file():
        fail(f"{path} is not a file")
    print(json.dumps({"file": str(path), **pdf_facts(path)}, indent=2))


def lookups(api):
    return api.names("tags/"), api.names("correspondents/"), api.names("document_types/")


def cmd_find(api, args):
    query = {"query": args.query, "page_size": args.limit, "fields": "id,title,created,correspondent,document_type,tags,original_file_name"}
    if args.tag:
        tag = api.named("tags/", args.tag, create=False)
        if tag is None:
            print("[]")
            return
        query["tags__id__all"] = tag
    results = api.request("documents/", query=query)["results"]
    tags, correspondents, types = lookups(api)
    print(json.dumps([summary(d, tags, correspondents, types, api.base) for d in results], indent=2, ensure_ascii=False))


def cmd_get(api, args):
    doc = api.request(f"documents/{args.id}/")
    tags, correspondents, types = lookups(api)
    out = summary(doc, tags, correspondents, types, api.base)
    out["notes"] = [n.get("note") for n in doc.get("notes", [])]
    out["characters"] = len(doc.get("content") or "")
    out["pages"] = (doc.get("content") or "").count("\f") + 1 if doc.get("content") else 0
    print(json.dumps(out, indent=2, ensure_ascii=False))


def cmd_text(api, args):
    content = api.request(f"documents/{args.id}/", query={"fields": "id,content"})["content"] or ""
    pages = content.split("\f")
    if not args.grep:
        for number, page in enumerate(pages, 1):
            if len(pages) > 1:
                print(f"\n=== page {number} ===")
            print(page.strip())
        return
    pattern = re.compile(args.grep, re.IGNORECASE)
    hits = []
    for number, page in enumerate(pages, 1):
        lines = page.splitlines()
        for index, line in enumerate(lines):
            if pattern.search(line):
                start, end = max(0, index - args.context), min(len(lines), index + args.context + 1)
                hits.append({"page": number if len(pages) > 1 else None, "text": "\n".join(lines[start:end]).strip()})
    print(json.dumps({"document": int(args.id), "pages": len(pages), "matches": hits[: args.limit]}, indent=2, ensure_ascii=False))


def multipart(fields, file_field, path):
    boundary = "----st-devices-" + uuid.uuid4().hex
    parts = []
    for name, value in fields:
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    filename = path.name.replace('"', "")
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {mime}\r\n\r\n".encode()
        + path.read_bytes()
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def add_tag(api, doc_id, tag_id):
    api.request("documents/bulk_edit/", data={"documents": [doc_id], "method": "add_tag", "parameters": {"tag": tag_id}}, method="POST")


def add_note(api, doc_id, text):
    existing = [n.get("note") for n in api.request(f"documents/{doc_id}/").get("notes", [])]
    if text not in existing:
        api.request(f"documents/{doc_id}/notes/", data={"note": text}, method="POST")


def cmd_upload(api, args):
    path = Path(args.file)
    if not path.is_file():
        fail(f"{path} is not a file")
    if path.stat().st_size > MAX_UPLOAD:
        fail("File is larger than 200 MiB")
    facts = pdf_facts(path) if path.suffix.lower() == ".pdf" or path.read_bytes()[:5] == b"%PDF-" else {"pdf": False}
    if args.kind in {"manual", "quick_start", "datasheet", "warranty"} and not facts.get("pdf"):
        fail(f"Refusing to upload a {args.kind} that is not a PDF: {facts.get('reason', 'not a PDF')}")
    if args.created and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", args.created):
        fail("--created must be YYYY-MM-DD")
    tag = api.named("tags/", TAG)
    doc_type = api.named("document_types/", DOCUMENT_TYPES[args.kind])
    md5 = hashlib.md5(path.read_bytes()).hexdigest()
    title = args.title.strip()
    if args.language:
        title = f"{title} ({args.language.upper()})" if f"({args.language.upper()})" not in title else title

    existing = api.request("documents/", query={"checksum__iexact": md5, "fields": "id,title"})["results"]
    if existing:
        doc_id = existing[0]["id"]
        add_tag(api, doc_id, tag)
        if args.note:
            add_note(api, doc_id, args.note)
        print(json.dumps({"id": doc_id, "duplicate": True, "title": existing[0]["title"],
                          "url": f"{api.base}/documents/{doc_id}/details"}, indent=2, ensure_ascii=False))
        return

    fields = [("title", title), ("tags", tag), ("document_type", doc_type)]
    if args.correspondent:
        fields.append(("correspondent", api.named("correspondents/", args.correspondent.strip().lower())))
    if args.created:
        fields.append(("created", args.created))
    body, content_type = multipart(fields, "document", path)
    task_id = api.request("documents/post_document/", data=body, method="POST", content_type=content_type)
    task_id = task_id if isinstance(task_id, str) else task_id.get("task_id")
    deadline = time.monotonic() + args.timeout
    while time.monotonic() < deadline:
        tasks = api.request("tasks/", query={"task_id": task_id})
        task = (tasks[0] if isinstance(tasks, list) and tasks else (tasks.get("results") or [None])[0] if isinstance(tasks, dict) else None)
        status = task and task.get("status")
        if status == "SUCCESS":
            doc_id = int(task["related_document"])
            break
        if status in {"FAILURE", "REVOKED"}:
            message = task.get("result") or ""
            duplicate = re.search(r"#(\d+)", message) if "uplicate" in message else None
            if duplicate:
                doc_id = int(duplicate.group(1))
                add_tag(api, doc_id, tag)
                if args.note:
                    add_note(api, doc_id, args.note)
                print(json.dumps({"id": doc_id, "duplicate": True, "message": message,
                                  "url": f"{api.base}/documents/{doc_id}/details"}, indent=2))
                return
            fail(f"Paperless could not import {path.name}: {message}")
        time.sleep(2)
    else:
        fail(f"Paperless task {task_id} is still running; check {api.base}/tasks and rerun upload (it is idempotent)")
    if args.note:
        add_note(api, doc_id, args.note)
    print(json.dumps({"id": doc_id, "duplicate": False, "title": title,
                      "url": f"{api.base}/documents/{doc_id}/details"}, indent=2, ensure_ascii=False))


def cmd_note(api, args):
    add_note(api, int(args.id), args.text)
    print(json.dumps({"id": int(args.id), "noted": True}))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("status")
    p = sub.add_parser("check")
    p.add_argument("file")
    p = sub.add_parser("find")
    p.add_argument("query")
    p.add_argument("--tag")
    p.add_argument("--limit", type=int, default=20)
    p = sub.add_parser("get")
    p.add_argument("id", type=int)
    p = sub.add_parser("text")
    p.add_argument("id", type=int)
    p.add_argument("--grep")
    p.add_argument("--context", type=int, default=1)
    p.add_argument("--limit", type=int, default=40)
    p = sub.add_parser("upload")
    p.add_argument("file")
    p.add_argument("--title", required=True)
    p.add_argument("--kind", choices=sorted(DOCUMENT_TYPES), default="manual")
    p.add_argument("--language")
    p.add_argument("--correspondent", help="Manufacturer or shop domain, e.g. synology.com")
    p.add_argument("--created", help="Document date, YYYY-MM-DD")
    p.add_argument("--note", help="Paperless note, e.g. 'S.T. device 12: Synology DS925neo+'")
    p.add_argument("--timeout", type=int, default=600)
    p = sub.add_parser("note")
    p.add_argument("id", type=int)
    p.add_argument("text")
    args = parser.parse_args()
    if args.command == "check":
        return cmd_check(None, args)
    api = Paperless()
    {"status": cmd_status, "find": cmd_find, "get": cmd_get, "text": cmd_text,
     "upload": cmd_upload, "note": cmd_note}[args.command](api, args)


if __name__ == "__main__":
    main()
