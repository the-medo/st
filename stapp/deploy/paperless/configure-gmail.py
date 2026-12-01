#!/usr/bin/env python3
"""Install a downloaded Google web OAuth client into the private Paperless runtime."""

import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qs, urlparse
import urllib.request

ROOT = Path.home() / ".local/share/stapp-paperless"
CONFIG = Path.home() / ".config/stapp/paperless-deployment.json"


def client_settings(document, origin):
    """Reject the wrong client type/callback before touching working configuration."""
    parsed = urlparse(origin)
    if parsed.scheme != "https" or not parsed.hostname or parsed.path or parsed.query or parsed.fragment:
        raise ValueError("The deployed URL must be an HTTPS origin")
    client = document.get("web") if isinstance(document, dict) else None
    if not isinstance(client, dict):
        raise ValueError("Download a Web application OAuth client, not a desktop client or service account")
    callback = origin + "/api/oauth/callback/"
    if callback not in client.get("redirect_uris", []):
        raise ValueError(f"The Google client must contain this exact redirect URI: {callback}")
    client_id = client.get("client_id", "")
    secret = client.get("client_secret", "")
    if not isinstance(client_id, str) or not re.fullmatch(r"[A-Za-z0-9-]+\.apps\.googleusercontent\.com", client_id):
        raise ValueError("Invalid Google OAuth client ID")
    # Google secrets use URL-safe characters. Reject dotenv interpolation/newlines.
    if not isinstance(secret, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", secret):
        raise ValueError("Invalid Google OAuth client secret")
    return {
        "PAPERLESS_GMAIL_OAUTH_CLIENT_ID": client_id,
        "PAPERLESS_GMAIL_OAUTH_CLIENT_SECRET": secret,
        "PAPERLESS_OAUTH_CALLBACK_BASE_URL": origin,
    }


def updated_environment(content, settings):
    retained = [line for line in content.splitlines()
                if line.partition("=")[0] not in settings]
    return "\n".join(retained + [f"{key}={value}" for key, value in settings.items()]) + "\n"


def atomic_private_write(path, content):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def validate_authorization_url(url, settings):
    parsed = urlparse(url)
    query = parse_qs(parsed.query)
    expected = {
        "client_id": settings["PAPERLESS_GMAIL_OAUTH_CLIENT_ID"],
        "redirect_uri": settings["PAPERLESS_OAUTH_CALLBACK_BASE_URL"] + "/api/oauth/callback/",
        "access_type": "offline",
        "response_type": "code",
    }
    return (parsed.scheme == "https" and parsed.hostname == "accounts.google.com"
            and all(query.get(key) == [value] for key, value in expected.items())
            and "https://mail.google.com/" in query.get("scope", [""])[0].split()
            and bool(query.get("state", [""])[0]))


def wait_ready(origin, settings):
    deadline = time.monotonic() + 150
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(origin + "/api/ui_settings/", timeout=10) as response:
                data = json.load(response)
            if validate_authorization_url(data.get("settings", {}).get("gmail_oauth_url", ""), settings):
                return
        except (OSError, ValueError):
            pass
        time.sleep(3)
    raise RuntimeError("Paperless did not expose the expected Gmail OAuth configuration")


def restart():
    subprocess.run(["systemctl", "--user", "restart", "stapp-paperless.service"],
                   check=True, timeout=150)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client-json", type=Path, required=True)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    origin = json.loads(CONFIG.read_text())["url"].rstrip("/")
    settings = client_settings(json.loads(args.client_json.read_text()), origin)
    if args.check_only:
        print("Valid Google web client and callback; configuration unchanged")
        return
    args.client_json.chmod(0o600)
    environment = ROOT / "paperless.env"
    with (ROOT / "gmail-configuration.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous = environment.read_text()
        candidate = updated_environment(previous, settings)
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        backup = ROOT / ("paperless.env.before-gmail-" + stamp)
        shutil.copy2(environment, backup)
        backup.chmod(0o600)
        atomic_private_write(environment, candidate)
        try:
            docker = shutil.which("docker") or str(Path.home() / ".local/bin/docker")
            subprocess.run([docker, "compose", "--project-directory", str(ROOT),
                            "-f", str(ROOT / "compose.yml"), "config", "--quiet"],
                           check=True, timeout=30)
            restart()
            wait_ready(origin, settings)
        except Exception:
            # Only roll back our write; do not overwrite a concurrent configuration edit.
            if environment.read_text() == candidate:
                atomic_private_write(environment, previous)
                restart()
            raise RuntimeError("Gmail setup failed; review the private service journal and configuration backup") from None
        print("Gmail OAuth enabled and callback verified: " + origin + "/mail")
        print("Choose Connect Gmail Account, authorize the mailbox, then save its email address.")
        print("No mail account or import rule was created by this installer.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        # Do not print credential values or subprocess environments.
        if isinstance(error, json.JSONDecodeError):
            sys.exit("The downloaded client file is not valid JSON")
        sys.exit(str(error))
