#!/usr/bin/env python3
"""Install and supervise a private Paperless instance with NAS document storage."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import urlparse

ROOT = Path.home() / ".local/share/stapp-paperless"
CONFIG = Path.home() / ".config/stapp/paperless-deployment.json"
NETWORK_FS = {"cifs", "nfs", "nfs4"}


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def compose_command(*args):
    docker = shutil.which("docker") or str(Path.home() / ".local/bin/docker")
    return [docker, "compose", "--project-directory", str(ROOT),
            "-f", str(ROOT / "compose.yml"), *args]


def compose(*args, **kwargs):
    return subprocess.run(compose_command(*args), check=True, **kwargs)


def private_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.write_text(json.dumps(value, indent=2) + "\n")
    path.chmod(0o600)


def filesystem(path):
    path.stat()  # Trigger the existing systemd automount before inspecting it.
    mounts = json.loads(run("findmnt", "-J", "-T", str(path),
                            "-o", "TARGET,SOURCE,FSTYPE"))["filesystems"]
    return next(m for m in reversed(mounts) if m["fstype"] != "autofs")


def check_storage(config):
    for path in [Path(config["mount"]), Path(config["library"]) / "media",
                 Path(config["library"]) / "consume"]:
        mount = filesystem(path)
        if mount["fstype"] not in NETWORK_FS or mount["source"] != config["source"]:
            raise RuntimeError("Expected NAS share is absent; refusing local fallback")
    for path in [ROOT, ROOT / "postgres", ROOT / "data", ROOT / "export"]:
        if filesystem(path)["fstype"] in NETWORK_FS:
            raise RuntimeError("Database, index and backup export must be on local storage")


def write_units():
    units = Path.home() / ".config/systemd/user"
    units.mkdir(parents=True, exist_ok=True)
    (units / "stapp-paperless.service").write_text(f"""[Unit]
Description=Paperless document archive
After=network-online.target
StartLimitIntervalSec=0

[Service]
Environment=PATH={Path.home()}/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/python3 {ROOT}/manage.py run
ExecStop=/usr/bin/python3 {ROOT}/manage.py stop-containers
Restart=always
RestartSec=30
TimeoutStopSec=120
UMask=0077

[Install]
WantedBy=default.target
""")
    (units / "stapp-paperless-backup.service").write_text(f"""[Unit]
Description=Paperless document export and database backup to local SSD
After=stapp-paperless.service

[Service]
Type=oneshot
Environment=PATH={Path.home()}/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/python3 {ROOT}/manage.py backup
TimeoutStartSec=infinity
UMask=0077
""")
    (units / "stapp-paperless-backup.timer").write_text("""[Unit]
Description=Nightly Paperless backup

[Timer]
OnCalendar=*-*-* 03:45:00 Europe/Budapest
Persistent=true
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
""")


def install(args):
    if CONFIG.exists() or ROOT.exists():
        raise RuntimeError("Already staged; use start/status or review the existing runtime")
    url = urlparse(args.url)
    if url.scheme != "https" or not url.hostname or url.path not in ("", "/") or url.query or url.fragment:
        raise ValueError("--url must be the HTTPS origin of a private reverse proxy")
    mount_path = Path(args.mount).resolve(strict=True)
    mount = filesystem(mount_path)
    if mount["fstype"] not in NETWORK_FS:
        raise RuntimeError("--mount must be an existing NAS mount")
    library = mount_path / "paperless"
    if library.exists():
        raise RuntimeError("Refusing to adopt an existing paperless directory")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", args.port))
    ROOT.mkdir(parents=True, mode=0o700)
    if filesystem(ROOT)["fstype"] in NETWORK_FS:
        raise RuntimeError("Runtime must be on local storage")
    library.mkdir(mode=0o770)
    for name in ("media", "consume"):
        (library / name).mkdir(mode=0o770)
    for name in ("postgres", "data", "export", "database-backups"):
        (ROOT / name).mkdir(mode=0o700)
    # PostgreSQL 18 stores PGDATA below this bind root and only chowns PGDATA.
    # Its postgres user must be able to traverse the parent after dropping root.
    # The enclosing runtime remains 0700; PGDATA itself remains 0700.
    (ROOT / "postgres").chmod(0o755)
    shutil.copy2(Path(__file__).with_name("compose.yml"), ROOT / "compose.yml")
    shutil.copytree(Path(__file__).with_name("domain_mail"), ROOT / "domain_mail",
                    ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copy2(__file__, ROOT / "manage.py")
    (ROOT / ".env").write_text(
        f"PAPERLESS_LIBRARY={library}\nPAPERLESS_PORT={args.port}\n"
        f"DB_PASSWORD={secrets.token_hex(32)}\n")
    (ROOT / "paperless.env").write_text(
        f"USERMAP_UID={os.getuid()}\nUSERMAP_GID={os.getgid()}\n"
        f"PAPERLESS_URL={args.url.rstrip('/')}\n"
        "PAPERLESS_TIME_ZONE=Europe/Budapest\n"
        f"PAPERLESS_SECRET_KEY={secrets.token_hex(64)}\n"
        "PAPERLESS_ADMIN_USER=household\n"
        f"PAPERLESS_ADMIN_PASSWORD={secrets.token_urlsafe(48)}\n"
        "PAPERLESS_AUTO_LOGIN_USERNAME=household\n"
        "PAPERLESS_ACCOUNT_ALLOW_SIGNUPS=false\n"
        f"PAPERLESS_OCR_LANGUAGE={args.ocr}\n"
        f"PAPERLESS_OCR_LANGUAGES={' '.join(args.ocr.split('+'))}\n"
        "PAPERLESS_CONSUMER_POLLING_INTERVAL=15\n"
        "PAPERLESS_CONSUMER_STABILITY_DELAY=10\n"
        "PAPERLESS_CONSUMER_RECURSIVE=true\n"
        "PAPERLESS_CONSUMER_DELETE_DUPLICATES=true\n"
        "PAPERLESS_TASK_WORKERS=1\nPAPERLESS_THREADS_PER_WORKER=2\n")
    for name in (".env", "paperless.env"):
        (ROOT / name).chmod(0o600)
    config = {"version": "3.5.1", "mount": str(mount_path), "source": mount["source"],
              "library": str(library), "port": args.port, "url": args.url.rstrip("/")}
    private_json(CONFIG, config)
    check_storage(config)
    write_units()
    compose("config", "--quiet")
    compose("pull")
    # Pin all resolved images by digest in the installed copy for reproducible restarts.
    images = run(*compose_command("config", "--images")).splitlines()
    content = (ROOT / "compose.yml").read_text()
    for image in images:
        digests = json.loads(run(compose_command()[0], "image", "inspect", image,
                                "--format", "{{json .RepoDigests}}"))
        if not digests:
            raise RuntimeError(f"No registry digest for {image}")
        content = content.replace(f"image: {image}\n", f"image: {digests[0]}\n")
    (ROOT / "compose.yml").write_text(content)
    run("systemctl", "--user", "daemon-reload")
    run("systemctl", "--user", "enable", "--now", "stapp-paperless.service")
    run("systemctl", "--user", "enable", "--now", "stapp-paperless-backup.timer")
    print(json.dumps(config, indent=2))


def backup(config):
    check_storage(config)
    with (ROOT / "backup.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        folder = ROOT / "database-backups"
        destination = folder / (time.strftime("paperless-%Y%m%d-%H%M%S") + ".dump")
        temporary = destination.with_suffix(".partial")
        try:
            with temporary.open("wb") as output:
                compose("exec", "-T", "db", "pg_dump", "-U", "paperless", "-Fc", "paperless", stdout=output)
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
        compose("exec", "-T", "webserver", "document_exporter", "../export",
                "--compare-checksums", "--no-progress-bar")
        # Keep metadata recoverable if the host SSD fails, too.
        nas_backups = Path(config["library"]) / "database-backups"
        nas_backups.mkdir(mode=0o770, exist_ok=True)
        if filesystem(nas_backups)["source"] != config["source"]:
            raise RuntimeError("Database backup destination is not on the expected NAS")
        nas_temporary = nas_backups / (destination.name + ".partial")
        try:
            shutil.copyfile(destination, nas_temporary)
            nas_temporary.replace(nas_backups / destination.name)
        finally:
            nas_temporary.unlink(missing_ok=True)
        private_json(ROOT / "backup-status.json", {
            "completed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "database": str(destination), "nas_database": str(nas_backups / destination.name),
            "export": str(ROOT / "export")})
        for location in (folder, nas_backups):
            for old in sorted(location.glob("paperless-*.dump"))[:-14]:
                old.unlink()
        print("Document export saved on SSD; database dumps saved on SSD and NAS")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    init = sub.add_parser("install")
    init.add_argument("--mount", required=True)
    init.add_argument("--url", required=True)
    init.add_argument("--port", type=int, default=18000)
    init.add_argument("--ocr", default="eng")
    for name in ("run", "start", "stop", "stop-containers", "status", "backup"):
        sub.add_parser(name)
    args = parser.parse_args()
    os.umask(0o077)
    if args.action == "install":
        install(args)
        return
    config = json.loads(CONFIG.read_text())
    if args.action == "run":
        check_storage(config)
        compose("up", "--abort-on-container-exit")
    elif args.action == "start":
        check_storage(config)
        run("systemctl", "--user", "start", "stapp-paperless.service")
    elif args.action == "stop":
        run("systemctl", "--user", "stop", "stapp-paperless.service")
    elif args.action == "stop-containers":
        compose("stop", "--timeout", "60")
    elif args.action == "backup":
        backup(config)
    else:
        print(json.dumps(config, indent=2))
        compose("ps")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        sys.exit(str(error))
