"""Private property editor, durable builder queue and atomic faceplate releases."""

import contextlib
import ctypes
import fcntl
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import droid_delivery
import droid_memory as memory
from droid_manifest import load_manifest, require
from droid_objects import object_catalog


def read(path):
    return json.loads(path.read_text())


def write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        json.dump(obj, out, ensure_ascii=False, indent=2)
        out.write("\n")
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


def sources(tree):
    require(
        tree.is_dir() and not tree.is_symlink(),
        f"Missing editable property folder: {tree}",
    )
    for path in sorted(tree.rglob("*")):
        mode = path.lstat().st_mode
        require(
            stat.S_ISREG(mode) or stat.S_ISDIR(mode),
            f"Use regular files in property sources: {path.name}",
        )
        if stat.S_ISREG(mode):
            yield path


def fingerprint(tree, *, content_only=False):
    digest = hashlib.sha256()
    for path in sources(tree):
        rel = path.relative_to(tree).as_posix()
        if content_only and rel == "build.json":
            continue
        digest.update(rel.encode() + b"\0" + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def copy_source(src, dst):
    fingerprint(src)
    shutil.copytree(src, dst)
    require(
        fingerprint(src) == fingerprint(dst),
        "The source changed while it was being copied. Please retry.",
    )


def exchange(a, b):
    # Both directories are on the property's filesystem; readers always see a whole source tree.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(a), -100, os.fsencode(b), 2):
        raise OSError(
            ctypes.get_errno(), "Could not atomically exchange property directories"
        )


class Property:
    steering_window = 20

    def __init__(self):
        cfg_path = Path(
            os.getenv("STAPP_DROID_CONFIG", Path.home() / ".config/stapp/droid.json")
        )
        cfg = read(cfg_path) if cfg_path.exists() else {}
        repo = os.getenv("STAPP_DROID_REPO") or cfg.get("repo")
        if not repo:
            checkout = subprocess.run(
                [
                    "git",
                    "-C",
                    str(Path(__file__).parent),
                    "worktree",
                    "list",
                    "--porcelain",
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            require(
                checkout.returncode == 0,
                "Install the droid builder or configure STAPP_DROID_REPO",
            )
            repo = checkout.stdout.splitlines()[0].removeprefix("worktree ")
        self.repo = Path(repo).resolve()
        self.root = Path(
            os.getenv("STAPP_DROID_ROOT", self.repo / "droid-property")
        ).resolve()
        self.src = self.root / "source"
        self.data = self.root / ".history"
        self.data.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.public = (
            Path(
                os.getenv(
                    "STAPP_WEB", cfg.get("web", Path.home() / ".local/lib/stapp/web")
                )
            )
            / "droid-world"
        )
        self.origin = os.getenv("STAPP_ORIGIN", cfg.get("origin", "")).rstrip("/")
        self.builder = Path(
            os.getenv(
                "STAPP_DROID_BUILD",
                self.repo / "stapp/apps/kiosk/scripts/build-property",
            )
        )
        self.model = os.getenv("STAPP_DROID_MODEL", cfg.get("model", "gpt-6-astra"))
        self.codex = os.getenv("STAPP_DROID_CODEX", cfg.get("codex", "codex"))
        self.skill = self.repo / ".agents/skills/st-droid-builder/SKILL.md"
        self.env = os.environ.copy()
        self._definition_revision = None
        self._manifest = {"rooms": []}
        self._catalog = {}
        if cfg.get("toolPath"):
            self.env["PATH"] = os.pathsep.join(
                [*cfg["toolPath"], self.env.get("PATH", os.defpath)]
            )
        if cfg.get("browser"):
            self.env.setdefault("BROWSER_EXECUTABLE", cfg["browser"])

    @contextlib.contextmanager
    def locked(self):
        with (self.data / "state.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            journal = self.data / "transaction.json"
            if journal.exists():
                self.finish(read(journal))
            path = self.data / "control.json"
            state = (
                read(path)
                if path.exists()
                else {"revision": None, "history": [], "jobs": {}}
            )
            now = time.time()
            if any(t["next"] <= now for t in state.get("objectTimers", {}).values()):
                _, catalog = self.definitions(state["revision"])
                memory.advance_rules(state, catalog, now, self.definitions)
                self.commit(state)
            yield state

    def snapshot(self, rev):
        return self.data / "revisions" / rev / "source"

    def definitions(self, rev):
        if rev != self._definition_revision:
            manifest = (
                read(self.snapshot(rev) / "property.json") if rev else {"rooms": []}
            )
            catalog = object_catalog(manifest)
            self._manifest, self._catalog, self._definition_revision = (
                manifest,
                catalog,
                rev,
            )
        return self._manifest, self._catalog

    def finish(self, txn):
        # The intent survives process restarts between updating the editable files and the public pointer.
        state, swap = txn["state"], txn["swap"]
        if swap:
            saved = self.snapshot(state["revision"])
            current = fingerprint(self.src)
            target = fingerprint(saved)
            if current != target:
                require(
                    current == swap,
                    "Editable files changed during publication. Restore the saved draft to resume.",
                )
                with tempfile.TemporaryDirectory(dir=self.data) as tmp:
                    staged = Path(tmp) / "source"
                    copy_source(saved, staged)
                    exchange(self.src, staged)
        write(self.data / "control.json", state)
        rev = state["revision"]
        active = memory.active_job(state)
        public_job = state.get("returning")
        if active:
            public_job = self.animation(active, active["status"])
            if active["status"] == "building":
                self.save_replay(active)
        manifest, catalog = self.definitions(rev)
        rooms = [r["id"] for r in manifest["rooms"]]
        deliveries, last_delivery = droid_delivery.projection(state, time.time())
        write(
            self.public / "state.json",
            {
                "revision": rev,
                "rooms": rooms,
                "deliveries": deliveries,
                "lastDelivery": last_delivery,
                "job": public_job,
                **memory.display_objects(
                    state, catalog, active, self.definitions, time.time()
                ),
            },
        )
        if receipt := txn.get("objectReceipt"):
            write(self.data / "object-receipts" / receipt["id"], receipt)
        (self.data / "transaction.json").unlink(missing_ok=True)

    def commit(self, state, swap=None, receipt=None):
        now = time.time()
        manifest, catalog = self.definitions(state["revision"])
        memory.install_rules(state, manifest, now)
        memory.record_frame(state, catalog, now, self.definitions)
        txn = {"state": state, "swap": swap}
        if receipt:
            txn["objectReceipt"] = receipt
        write(self.data / "transaction.json", txn)
        self.finish(txn)

    def job(self, state, ident, device="owner"):
        jobs = state["jobs"]
        if device != "owner":
            jobs = {k: v for k, v in jobs.items() if v.get("device", "owner") == device}
        if not ident:
            latest = list(reversed(jobs.values()))
            return next(
                (j for j in latest if j["status"] in ("designing", "building")),
                next(
                    (j for j in latest if j["status"] == "queued"),
                    latest[0] if latest else None,
                ),
            )
        require(ident in jobs, f"Unknown droid job: {ident}")
        return jobs[ident]

    @staticmethod
    def animation(job, phase):
        keys = (
            "id",
            "startedAt",
            "buildAt",
            "clearAt",
            "target",
            "newRoom",
            "newRooms",
            "baseRevision",
        )
        return {**{k: job[k] for k in keys if k in job}, "phase": phase}

    def save_replay(self, job):
        path = self.public / "replays" / (job["id"] + ".json")
        rooms = read(self.snapshot(job["release"]) / "property.json")["rooms"]
        record = {
            "revision": job["release"],
            "baseRevision": job["baseRevision"],
            "stageAt": job.get("stageAt", job["buildAt"] + self.travel_time(rooms)),
            "job": self.animation(job, "building"),
        }
        if "objectFrames" in job:
            record["objectFrames"] = job["objectFrames"]
        if not path.exists() or read(path) != record:
            write(path, record)

    @staticmethod
    def travel_time(rooms):
        return 12 + 6 * len(rooms)

    def replay(self, req):
        with self.locked() as s:
            if req.get("id"):
                job = self.job(s, req["id"], req.get("device", "owner"))
            else:
                # The latest published construction is visible to the whole household.
                job = next(
                    (j for j in reversed(s["jobs"].values()) if j.get("release")),
                    None,
                )
            require(
                job and job.get("release"), "No recorded construction for this request"
            )
            self.save_replay(job)
            return {
                "id": job["id"],
                "target": job["target"],
                "revision": job["release"],
                "url": self.link(job["release"])["url"] + "&replay=" + job["id"],
            }

    def steer(self, req):
        text = req.get("prompt")
        require(
            isinstance(text, str) and 0 < len(text.strip()) <= 2000,
            "Supply a design change (up to 2000 characters)",
        )
        device, key = req.get("device", "owner"), req.get("request_key")
        with self.locked() as s:
            jobs = [
                j
                for j in s["jobs"].values()
                if device == "owner" or j.get("device") == device
            ]
            if req.get("id"):
                jobs = [self.job(s, req["id"], device)]
            if key:
                for j in jobs:
                    if any(
                        e.get("key") == key and e.get("device") == device
                        for e in j.get("steering", [])
                    ):
                        return j
            active = next((j for j in jobs if j["status"] == "designing"), None)
            job = active or next(
                (j for j in reversed(jobs) if j["status"] == "queued"), None
            )
            require(
                job,
                "No queued or designing project to steer. Start a new request to change a finished build.",
            )
            events = job.setdefault("steering", [])
            require(len(events) < 32, "This job already has 32 design changes")
            events.append(
                {"text": text.strip(), "at": time.time(), "device": device, "key": key}
            )
            self.commit(s)
            return job

    def draft(self, ident):
        return self.data / "drafts" / ident / "source"

    def query(self, req):
        prompt = req.get("prompt")
        require(
            isinstance(prompt, str) and prompt.strip() and len(prompt) <= 16000,
            "Supply a property build request (up to 16000 characters)",
        )
        key = req.get("id") or (
            uuid.uuid5(uuid.NAMESPACE_URL, str(req["request_key"]))
            if req.get("request_key")
            else uuid.uuid4()
        )
        ident = str(uuid.UUID(str(key)))
        with self.locked() as s:
            if ident in s["jobs"]:
                old = s["jobs"][ident]
                require(
                    old.get("device", "owner") == req.get("device", "owner")
                    and (
                        old["prompt"] == prompt
                        or (
                            req.get("request_key")
                            and req["request_key"] == old.get("request_key")
                        )
                    ),
                    "A different request already uses this job ID",
                )
                return old
            require(
                s["revision"], "Publish the initial property before starting a builder"
            )
            job = {
                "id": ident,
                "status": "queued",
                "prompt": prompt,
                "device": req.get("device", "owner"),
                "request_key": req.get("request_key"),
                "createdAt": time.time(),
                "model": self.model,
            }
            s["jobs"][ident] = job
            self.commit(s)
            return job

    def prepare(self, tree):
        with tempfile.TemporaryDirectory(dir=self.data) as tmp:
            src, output = Path(tmp) / "source", Path(tmp) / "output"
            copy_source(tree, src)
            manifest = load_manifest(src)
            base = fingerprint(src)
            start = subprocess.run(
                [self.builder, src, output],
                check=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                env=self.env,
                cwd=self.repo,
                text=True,
                timeout=360,
            )
            require(
                start.returncode == 0,
                "Property render check failed: " + start.stdout[-3000:],
            )
            html = output / "index.html"
            require(
                html.is_file() and html.stat().st_size > 100,
                "Builder did not produce the faceplate document",
            )
            sampler = output / "locate-objects.mjs"
            digest = hashlib.sha256(
                (base + hashlib.sha256(html.read_bytes()).hexdigest()).encode()
            )
            if sampler.is_file():
                digest.update(hashlib.sha256(sampler.read_bytes()).digest())
            rev = digest.hexdigest()[:24]
            with self.locked():
                dst = self.snapshot(rev)
                if not dst.exists():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(src, dst)
                if sampler.is_file():
                    os.replace(sampler, dst.parent / sampler.name)
                live = self.public / "releases" / rev
                if not (live / "index.html").is_file():
                    live.mkdir(parents=True, exist_ok=True)
                    with (
                        tempfile.NamedTemporaryFile(dir=live, delete=False) as new,
                        html.open("rb") as f,
                    ):
                        shutil.copyfileobj(f, new)
                    os.replace(new.name, live / "index.html")
            return rev, base, manifest

    def link(self, rev, preview=False):
        url = f"{self.origin}/?house=map"
        return {"revision": rev, "url": url + ("&draft=" + rev if preview else "")}

    def publish(self, s, rev):
        prior = s["revision"]
        if prior == rev:
            return
        # A renderer upgrade can rebuild identical source. Undo follows actual property edits.
        if prior and fingerprint(self.snapshot(prior)) != fingerprint(
            self.snapshot(rev)
        ):
            s["history"].append(prior)
        s["revision"] = rev
        s.pop("returning", None)

    def edit(self, req):
        op, ident = req["op"], req.get("id")
        with self.locked() as s:
            job = self.job(s, ident) if ident else None
            if job:
                require(
                    job["status"] not in ("queued", "designing"),
                    "The agent is still working on this draft",
                )
            tree = self.draft(ident) if job else self.src
            before, head = fingerprint(self.src), s["revision"]
        rev, base, _ = self.prepare(tree)
        if op == "preview":
            return self.link(rev, True)
        with self.locked() as s:
            require(
                s["revision"] == head
                and fingerprint(self.src) == before
                and fingerprint(tree) == base,
                "The property changed. Preview the latest source and retry.",
            )
            if job:
                require(
                    job.get("base") == before or base == before,
                    "The editable source has newer changes. Merge the saved draft into source and publish it.",
                )
            if s["revision"] != rev:
                for active in s["jobs"].values():
                    if active["status"] == "building":
                        active.update(status="superseded", finishedAt=time.time())
            self.publish(s, rev)
            self.commit(s, before if job else None)
        return self.link(rev)

    def undo(self):
        with self.locked() as s:
            require(s["history"], "No previous property revision")
            current = fingerprint(self.src)
            require(
                current == fingerprint(self.snapshot(s["revision"])),
                "The editable source contains unpublished changes. Save them before undo.",
            )
            for j in s["jobs"].values():
                if j["status"] == "building":
                    j.update(status="undone", finishedAt=time.time())
            s["revision"] = s["history"].pop()
            s.pop("returning", None)
            self.commit(s, current)
            return self.link(s["revision"])

    @staticmethod
    def job_report(job):
        fields = (
            "id",
            "status",
            "model",
            "prompt",
            "createdAt",
            "startedAt",
            "buildAt",
            "clearAt",
            "finishedAt",
            "summary",
            "target",
            "error",
            "proposal",
            "proposalAt",
        )
        report = {key: job[key] for key in fields if key in job}
        if job.get("steering"):
            report["steering"] = [
                {"text": e["text"], "at": e["at"]} for e in job["steering"]
            ]
        return report

    def read_objects(self, req):
        key = req.get("object")
        with self.locked() as s:
            rev = s["revision"]
            _, catalog = self.definitions(rev)
            require(
                key is None or isinstance(key, str) and key in catalog,
                f"Unknown house object: {key}",
            )
            records = [
                memory.object_record(s, d)
                for d in catalog.values()
                if key is None or d["id"] == key
            ]
            epoch = time.time()
            job = s.get("returning")
            active = memory.active_job(s)
            if active:
                job = self.animation(active, active["status"])
                if active["status"] == "building" and int(epoch) < active["buildAt"]:
                    rev = active["baseRevision"]
            manifest, display_catalog = self.definitions(rev)
            objects = memory.projection(s, display_catalog)
        # Snapshot under the property lock, then sample that instant in the recorded engine.
        # The sampler is built solely from repository code. Household models are inert JSON here.
        sampler = self.snapshot(rev).parent / "locate-objects.mjs" if rev else None
        if (
            sampler
            and sampler.is_file()
            and any(r["kind"] == "possession" for r in records)
        ):
            payload = {
                "manifest": manifest,
                "objects": objects,
                "epoch": epoch,
                "job": job,
            }
            result = subprocess.run(
                ["bun", str(sampler)],
                input=json.dumps(payload),
                text=True,
                capture_output=True,
                cwd=sampler.parent,
                env={"PATH": self.env["PATH"]},
                timeout=5,
                check=True,
            )
            locations = json.loads(result.stdout)["items"]
            for record in records:
                if record["id"] in locations:
                    record["location"] = locations[record["id"]]
        return {"object": records[0]} if key is not None else {"objects": records}

    def set_object(self, req):
        with self.locked() as s:
            _, catalog = self.definitions(s["revision"])
            key = req.get("object")
            changes = {k: req[k] for k in ("state", "placement") if k in req}
            receipt_id = None
            signature = [key, changes, req.get("expectedVersion")]
            if req.get("request_key"):
                identity = [req.get("device", "owner"), req["request_key"]]
                receipt_id = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
                path = self.data / "object-receipts" / receipt_id
                if path.exists():
                    saved = read(path)
                    require(
                        saved["signature"] == signature,
                        "A different object change already uses this request key",
                    )
                    return saved["reply"]
            require(
                isinstance(key, str) and key in catalog, f"Unknown house object: {key}"
            )
            reply = {
                "object": memory.apply_change(
                    s,
                    catalog[key],
                    changes,
                    time.time(),
                    req.get("device", "owner"),
                    req.get("expectedVersion"),
                )
            }
            receipt = (
                {"id": receipt_id, "signature": signature, "reply": reply}
                if receipt_id
                else None
            )
            self.commit(s, receipt=receipt)
            return reply

    def rpc(self, req):
        op = req["op"]
        if op in ("order", "catalogue"):
            return droid_delivery.order(self, req)
        if op == "objects":
            return self.read_objects(req)
        if op == "set_object":
            return self.set_object(req)
        if op == "query":
            return self.job_report(self.query(req))
        if op == "steer":
            return self.job_report(self.steer(req))
        if op == "replay":
            return self.replay(req)
        if op in ("preview", "publish"):
            return self.edit(req)
        if op == "undo":
            return self.undo()
        require(op == "status", "Unknown droid operation")
        with self.locked() as s:
            job = self.job(s, req.get("id"), req.get("device", "owner"))
            result = self.job_report(job) if job else {"status": "idle"}
            result["revision"] = s["revision"]
            if req.get("device", "owner") == "owner":
                result["workspace"] = str(self.src)
                if job and job["status"] == "failed":
                    result["draft"] = str(self.draft(job["id"]))
            return result

    def invoke_agent(self, job, work, prompt, *, answer=None):
        # Do not pass runtime credentials or the host's integrations to the authoring subprocess.
        env = {
            k: v
            for k, v in self.env.items()
            if k
            in {
                "HOME",
                "USER",
                "LOGNAME",
                "PATH",
                "LANG",
                "LC_ALL",
                "TMPDIR",
                "CODEX_HOME",
                "SSL_CERT_FILE",
                "SSL_CERT_DIR",
                "XDG_RUNTIME_DIR",
            }
        }
        cmd = [
            self.codex,
            "exec",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "--ephemeral",
            "--sandbox",
            "read-only" if answer else "workspace-write",
            "-m",
            job["model"],
            "-c",
            'model_reasoning_effort="low"'
            if answer
            else 'model_reasoning_effort="medium"',
            "-C",
            str(work),
        ]
        if answer:
            cmd.extend(["--output-last-message", str(answer)])
        cmd.append("-")
        log = self.draft(job["id"]).parent / "agent.log"
        with log.open("ab") as stream:
            p = subprocess.run(
                cmd,
                input=prompt.encode(),
                check=False,
                stdout=stream,
                stderr=subprocess.STDOUT,
                env=env,
                cwd=work,
                timeout=180 if answer else 1800,
            )
        if p.returncode:
            lines = log.read_text(errors="replace").splitlines()
            message = next(
                (x for x in reversed(lines) if "error" in x.lower() and len(x) < 700),
                f"exit {p.returncode}",
            )
            raise RuntimeError("The property agent failed: " + message)

    @staticmethod
    def brief(job):
        requests = [job["prompt"], *(e["text"] for e in job.get("steering", []))]
        return "\n".join(f"{i}. {item}" for i, item in enumerate(requests, 1))

    def propose(self, job, work):
        data = load_manifest(work)
        layout = [
            {"id": r["id"], "name": r["name"], "col": r["col"], "row": r["row"]}
            for r in data["rooms"]
        ]
        prompt = (
            "You are S.T., the droid who lives in this miniature house. Give the owner a concrete plan "
            "for the request below. Mention the location and what you will build or do there. Speak in the "
            "owner's language, in first person, in one or two short sentences, at most 400 characters. "
            "Return just the spoken plan. Use this map, with increasing columns east and rows south. "
            "For a new room use an adjacent free cell. Work from the supplied data.\n"
            + json.dumps({"rooms": layout, "doors": data["doors"]}, ensure_ascii=False)
            + "\nOwner's requests, latest takes precedence:\n"
            + self.brief(job)
        )
        answer = self.draft(job["id"]).parent / "proposal.txt"
        self.invoke_agent(job, work, prompt, answer=answer)
        proposal = " ".join(answer.read_text().split())
        require(
            0 < len(proposal) <= 1200,
            "The builder did not provide a short spoken design proposal",
        )
        return proposal

    def run_agent(self, job, work):
        prompt = (
            "You are S.T., the resident of this miniature property. Your current directory is your private editable draft. "
            "Make the requested changes in this draft, preserving prior work that still fits. Give the result a place in your daily life. "
            "The publisher will rehearse and render your work. Finish by writing build.json.\n\n"
            + self.skill.read_text()
            + "\n\nInitial proposal:\n"
            + job["proposal"]
            + "\n\nOwner's requests in order. Later directions override the proposal and earlier requests:\n"
            + self.brief(job)
        )
        if job.get("repair"):
            prompt += (
                "\nYour draft failed its pre-publication check. Resolve the cause in the existing draft:\n"
                + job["repair"]
            )
        self.invoke_agent(job, work, prompt)

    def design(self, ident):
        draft = self.draft(ident)
        with self.locked() as s:
            j = s["jobs"][ident]
            copy_source(self.src, draft)
            j.update(
                status="designing",
                objectFrames=[],
                startedAt=time.time(),
                base=fingerprint(draft),
                baseContent=fingerprint(draft, content_only=True),
                baseRevision=s["revision"],
            )
            self.commit(s)
            job = dict(j)
        # Keep the agent's writable root outside the main Git checkout.
        # Keep a reference so an interrupted agent's partial files remain recoverable.
        with tempfile.TemporaryDirectory(prefix="st-droid-agent-") as tmp:
            work = Path(tmp) / "source"
            copy_source(draft, work)
            (work / "build.json").unlink(missing_ok=True)
            marker = draft.parent / "work-path.json"
            write(marker, str(work))
            try:
                proposal = self.propose(job, work)
                with self.locked() as s:
                    s["jobs"][ident].update(proposal=proposal, proposalAt=time.time())
                    self.commit(s)
                # The agent can design immediately. Reserve time to react to even a very fast build.
                offer_until = time.monotonic() + self.steering_window
                repair = None
                while True:
                    with self.locked() as s:
                        job = dict(s["jobs"][ident], repair=repair)
                    self.run_agent(job, work)
                    with self.locked() as s:
                        if job.get("steering") != s["jobs"][ident].get("steering"):
                            repair = None
                            continue
                    try:
                        result = self.check_build(work, job)
                    except (ValueError, KeyError, TypeError, FileNotFoundError) as exc:
                        if repair:
                            raise
                        repair = str(exc)[:3500]
                        continue
                    time.sleep(max(0, offer_until - time.monotonic()))
                    # Check once more under the publication lock. An accepted direction can never miss the cut.
                    with self.locked() as s:
                        if job.get("steering") != s["jobs"][ident].get("steering"):
                            repair = None
                            continue
                        self.save_work(draft)
                        self.start_construction(s, job, *result)
                        break
            finally:
                self.save_work(draft)

    def check_build(self, draft, job):
        require(
            fingerprint(draft, content_only=True) != job["baseContent"],
            "Agent produced no property changes",
        )
        manifest = load_manifest(draft)
        report = read(draft / "build.json")
        rooms = {r["id"]: r for r in manifest["rooms"]}
        target = report.get("target")
        require(
            isinstance(target, str)
            and target in rooms
            and isinstance(report.get("summary"), str)
            and report["summary"].strip(),
            "build.json needs a room target and summary",
        )
        rev, _, _ = self.prepare(draft)
        return rev, rooms, target, report["summary"][:1500]

    def start_construction(self, s, job, rev, rooms, target, summary):
        j = s["jobs"][job["id"]]
        require(
            s["revision"] == job["baseRevision"]
            and fingerprint(self.src) == job["base"],
            "Newer property edits arrived during design. The draft is saved for merging.",
        )
        old = {
            r["id"]
            for r in read(self.snapshot(s["revision"]) / "property.json")["rooms"]
        }
        added = sorted(set(rooms) - old)
        travel = self.travel_time(rooms)
        build_at = max(time.time(), j["startedAt"] + travel)
        duration = sum(st["seconds"] for st in rooms[target].get("stages", [])) or 16
        j.update(
            status="building",
            target=target,
            summary=summary,
            newRooms=added,
            newRoom=target in added,
            buildAt=build_at,
            stageAt=build_at + travel,
            clearAt=build_at + 2 * travel + duration + 10,
            release=rev,
        )
        self.publish(s, rev)
        self.commit(s, job["base"])

    def save_work(self, draft):
        marker = draft.parent / "work-path.json"
        if marker.is_file():
            work = Path(read(marker))
            if work.is_dir():
                with tempfile.TemporaryDirectory(dir=draft.parent) as tmp:
                    staged = Path(tmp) / "source"
                    copy_source(work, staged)
                    exchange(draft, staged)
            marker.unlink()

    def fail_design(self, state, job, message):
        now = time.time()
        if job["status"] == "designing" and job["baseRevision"] == state["revision"]:
            rooms = read(self.snapshot(state["revision"]) / "property.json")["rooms"]
            state["returning"] = {
                "id": job["id"],
                "phase": "returning",
                "startedAt": job["startedAt"],
                "returnAt": now,
                "clearAt": now + 2 * self.travel_time(rooms) + 10,
            }
        job.update(status="failed", error=message, finishedAt=now)
        self.commit(state)

    def tick(self):
        with self.locked() as s:
            if returning := s.get("returning"):
                if time.time() < returning["clearAt"]:
                    return
                del s["returning"]
                self.commit(s)
            for j in s["jobs"].values():
                if j["status"] == "building":
                    if time.time() < j["clearAt"]:
                        return
                    j.update(status="completed", finishedAt=j["clearAt"])
                    self.commit(s)
                elif j["status"] == "designing":
                    try:
                        self.save_work(self.draft(j["id"]))
                    except (ValueError, OSError) as exc:
                        print(
                            "Could not recover draft:", exc, file=sys.stderr, flush=True
                        )
                    self.fail_design(
                        s,
                        j,
                        "Builder service restarted during design. The previous release is still live.",
                    )
                    return
            queued = next(
                (j["id"] for j in s["jobs"].values() if j["status"] == "queued"), None
            )
        if queued:
            try:
                self.design(queued)
            except (
                ValueError,
                KeyError,
                TypeError,
                RuntimeError,
                OSError,
                subprocess.SubprocessError,
            ) as exc:
                with self.locked() as s:
                    j = s["jobs"][queued]
                    if j["status"] in ("queued", "designing"):
                        self.fail_design(s, j, str(exc))

    def serve(self):
        with (self.data / "worker.lock").open("a") as f:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)

            # Design and Chromium can occupy the builder for minutes. Keep the resident's
            # wall-clock assignments running even then and when every display is asleep.
            def house_clock():
                while True:
                    time.sleep(60 - time.time() % 60)
                    try:
                        with self.locked():
                            pass
                    except (ValueError, KeyError, OSError) as exc:
                        print("House clock:", exc, file=sys.stderr, flush=True)

            threading.Thread(
                target=house_clock, name="house-clock", daemon=True
            ).start()
            while True:
                self.tick()
                time.sleep(1)


if __name__ == "__main__":
    try:
        prop = Property()
        if sys.argv[1:] == ["worker"]:
            prop.serve()
        elif sys.argv[1:] == ["rpc"]:
            print(json.dumps(prop.rpc(json.load(sys.stdin)), ensure_ascii=False))
        else:
            raise ValueError("Use rpc or worker")
    except (
        ValueError,
        KeyError,
        TypeError,
        RuntimeError,
        OSError,
        subprocess.SubprocessError,
    ) as error:
        if sys.argv[1:] == ["rpc"]:
            print(json.dumps({"error": str(error)}))
        else:
            print(str(error), file=sys.stderr)
        sys.exit(1)
