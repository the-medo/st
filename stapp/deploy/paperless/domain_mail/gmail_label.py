"""Preview/apply Gmail labels using the live Paperless rule's filename filters.

Run inside the Paperless container. Only Gmail metadata is downloaded. Message
content, attachment bytes, read state and existing labels are never changed.
The private scan manifest supports interrupted, idempotent application.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import fcntl
import hashlib
import json
import os
from pathlib import Path
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from .routing import correspondence_domain

BASE = "https://gmail.googleapis.com/gmail/v1/users/me/"


class GmailError(RuntimeError):
    def __init__(self, status, reasons):
        self.status = status
        super().__init__(f"Gmail request failed: HTTP {status}, reasons {sorted(reasons)}")


def private_json(path, value):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w") as out:
        json.dump(value, out, ensure_ascii=False)
    temporary.chmod(0o600)
    temporary.replace(path)


class Gmail:
    def __init__(self, account):
        from paperless_mail.oauth import PaperlessMailOAuth2Manager
        self.account = account
        # Refresh once before concurrent reads; never log credentials.
        PaperlessMailOAuth2Manager().refresh_account_oauth_token(account)
        account.refresh_from_db()
        self.rate_lock = threading.Lock()
        self.next_request = 0.0

    def request(self, path, params=None, body=None):
        url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
        for attempt in range(6):
            with self.rate_lock:
                delay = self.next_request - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                # New Google projects: full-message metadata costs 60 units;
                # the per-user limit is 6,000 units/minute, even with fields=.
                self.next_request = time.monotonic() + 0.8
            req = urllib.request.Request(
                url, data=json.dumps(body).encode() if body is not None else None,
                headers={"Authorization": "Bearer " + self.account.password,
                         "Content-Type": "application/json"},
            )
            try:
                with urllib.request.urlopen(req, timeout=45) as response:
                    data = response.read()
                    return json.loads(data) if data else {}
            except urllib.error.HTTPError as error:
                try:
                    detail = json.load(error).get("error", {})
                    reasons = {x.get("reason", "") for x in detail.get("errors", [])}
                except (ValueError, AttributeError):
                    reasons = set()
                retryable = error.code in {429, 500, 502, 503, 504} or (
                    error.code == 403 and bool(reasons & {"rateLimitExceeded", "userRateLimitExceeded"}))
                if retryable and attempt < 5:
                    time.sleep(min(2 ** attempt, 20))
                    continue
                raise GmailError(error.code, reasons) from None

    def list_ids(self, query):
        params = {"q": query, "maxResults": 500,
                  "fields": "messages(id),nextPageToken"}
        ids = []
        while True:
            result = self.request("messages", params)
            ids.extend(m["id"] for m in result.get("messages", []))
            if not result.get("nextPageToken"):
                return list(dict.fromkeys(ids))
            params["pageToken"] = result["nextPageToken"]


def payload_fields(depth=12):
    fields = "filename,mimeType,headers(name,value)"
    for _ in range(depth):
        fields = "filename,mimeType,headers(name,value),parts(" + fields + ")"
    return "id,labelIds,payload(" + fields + ")"


def attachment_names(payload):
    headers = {h["name"].lower(): h["value"] for h in payload.get("headers", [])}
    # Matches ATTACHMENTS_ONLY in Paperless, including absence of disposition.
    if (payload.get("filename") and
            headers.get("content-disposition", "").split(";", 1)[0].strip().lower() == "attachment"):
        yield payload["filename"]
    for part in payload.get("parts", []):
        yield from attachment_names(part)


def policy(rule):
    return {"rule_id": rule.pk, "account_id": rule.account_id,
            "folder": rule.folder, "attachment_type": rule.attachment_type,
            "include": rule.filter_attachment_filename_include,
            "exclude": rule.filter_attachment_filename_exclude}


def inspect_message(message, rule):
    from paperless_mail.mail import MailAccountHandler
    payload = message.get("payload", {})
    headers = {h["name"].lower(): h["value"] for h in payload.get("headers", [])}
    keep, excluded, unsupported = [], [], []
    for name in attachment_names(payload):
        if not MailAccountHandler.filename_inclusion_matches(None, rule.filter_attachment_filename_include, name):
            unsupported.append(name)
        elif MailAccountHandler.filename_exclusion_matches(None, rule.filter_attachment_filename_exclude, name):
            excluded.append(name)
        else:
            keep.append(name)
    aliases = [x for x in os.environ.get("ST_PAPERLESS_OWN_ADDRESSES", "").split(",") if x]
    return {"id": message["id"], "labels": message.get("labelIds", []),
            "keep": keep, "excluded": excluded, "unsupported": unsupported,
            "domain": correspondence_domain(headers.get("from", ""),
                       [headers.get("to", "")], [headers.get("cc", "")],
                       [rule.account.username, *aliases])}


def scan(gmail, rule, directory, transport="imap"):
    cache = directory / "metadata"
    cache.mkdir(mode=0o700, exist_ok=True)
    query = "has:attachment -in:spam -in:trash -in:drafts"
    ids = gmail.list_ids(query)
    print(json.dumps({"candidate_messages": len(ids)}), flush=True)
    labels = gmail.request("labels", {"fields": "labels(id,name)"})["labels"]
    label_id = next((x["id"] for x in labels if x["name"] == rule.folder), None)
    policy_hash = hashlib.sha256(json.dumps(policy(rule), sort_keys=True).encode()).hexdigest()

    def inspect(mid):
        path = cache / (mid + ".json")
        if path.exists():
            cached = json.loads(path.read_text())
            if cached.get("policy_hash") == policy_hash:
                return cached["result"]
        result = inspect_message(gmail.request("messages/" + mid,
                                 {"format": "full", "fields": payload_fields()}), rule)
        private_json(path, {"policy_hash": policy_hash, "result": result})
        return result

    messages = []
    if transport == "imap":
        from .imap_metadata import messages as imap_messages
        def progress(done, total):
            if done % 250 == 0 or done == total:
                print(json.dumps({"inspected": done, "total": total, "transport": "imap"}), flush=True)
        for raw in imap_messages(rule.account, query, set(ids), label_id, rule.folder, progress):
            result = inspect_message(raw, rule)
            messages.append(result)
            private_json(cache / (result["id"] + ".json"),
                         {"policy_hash": policy_hash, "result": result})
    else:
        pool = ThreadPoolExecutor(max_workers=3)
        try:
            futures = {pool.submit(inspect, mid): mid for mid in ids}
            for future in as_completed(futures):
                messages.append(future.result())
                if len(messages) % 250 == 0:
                    print(json.dumps({"inspected": len(messages), "total": len(ids)}), flush=True)
        finally:
            pool.shutdown(wait=True, cancel_futures=True)
    messages.sort(key=lambda row: row["id"])
    eligible = [row for row in messages if row["keep"]]
    summary = {
        "messages_scanned": len(messages), "eligible_messages": len(eligible),
        "already_labeled": sum(label_id in row["labels"] for row in eligible),
        "attachments_to_keep": sum(len(row["keep"]) for row in eligible),
        "boilerplate_attachments_excluded": sum(len(row["excluded"]) for row in messages),
        "boilerplate_only_messages": sum(bool(row["excluded"]) and not row["keep"] for row in messages),
        "mixed_messages": sum(bool(row["excluded"]) for row in eligible),
        "domains": len({row["domain"] for row in eligible}),
    }
    manifest = {"policy": policy(rule), "query": query, "created_at": time.time(),
                "summary": summary, "messages": messages}
    private_json(directory / "scan.json", manifest)
    print(json.dumps(summary), flush=True)


def apply(gmail, rule, directory):
    manifest = json.loads((directory / "scan.json").read_text())
    if manifest["policy"] != policy(rule):
        raise RuntimeError("Mail filters changed since preview; scan again")
    if not rule.enabled:
        raise RuntimeError("Enable and verify the importer before applying labels")
    labels = gmail.request("labels", {"fields": "labels(id,name)"})["labels"]
    label_id = next(x["id"] for x in labels if x["name"] == rule.folder)
    eligible = {row["id"] for row in manifest["messages"] if row["keep"]}
    # A saved preview can outlive a message's move to Spam/Trash or deletion.
    # Refresh the candidate set before applying it, without admitting new mail
    # that was never reviewed in the preview.
    current = set(gmail.list_ids("has:attachment -in:spam -in:trash -in:drafts"))
    skipped_since_preview = len(eligible - current)
    eligible &= current
    before = set(gmail.list_ids('label:"' + rule.folder + '"'))
    target = sorted(eligible - before)
    private_json(directory / "apply.json", {"target_ids": target, "completed_ids": []})
    completed = []
    for offset in range(0, len(target), 500):
        batch = target[offset:offset + 500]
        gmail.request("messages/batchModify", body={"ids": batch, "addLabelIds": [label_id]})
        completed.extend(batch)
        private_json(directory / "apply.json", {"target_ids": target, "completed_ids": completed})
        print(json.dumps({"labeled": len(completed), "target": len(target)}), flush=True)
    for _ in range(6):
        after = set(gmail.list_ids('label:"' + rule.folder + '"'))
        missing = eligible - after
        if not missing:
            break
        time.sleep(5)
    result = {"newly_labeled": len(target), "already_labeled": len(eligible & before),
              "verified_labeled": len(eligible & after), "missing": len(missing),
              "skipped_since_preview": skipped_since_preview,
              "completed_at": time.time()}
    private_json(directory / "result.json", result)
    print(json.dumps(result), flush=True)
    if missing:
        raise RuntimeError("Some labels were not visible during verification; rerun apply")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["scan", "apply"])
    parser.add_argument("--rule-id", type=int, required=True)
    parser.add_argument("--state-dir", type=Path, required=True)
    parser.add_argument("--transport", choices=["imap", "api"], default="imap")
    args = parser.parse_args()
    os.umask(0o077)
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "paperless.settings")
    import django
    django.setup()
    from paperless_mail.models import MailRule
    rule = MailRule.objects.select_related("account").get(pk=args.rule_id)
    if rule.attachment_type != MailRule.AttachmentProcessing.ATTACHMENTS_ONLY:
        raise RuntimeError("Only attachment-only rules are supported")
    args.state_dir.mkdir(parents=True, mode=0o700, exist_ok=True)
    with (args.state_dir / "operation.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        gmail = Gmail(rule.account)
        if args.action == "scan":
            scan(gmail, rule, args.state_dir, args.transport)
        else:
            apply(gmail, rule, args.state_dir)


if __name__ == "__main__":
    main()
