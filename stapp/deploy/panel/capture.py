"""Publish PNG frames from the dedicated faceplate output; run in its Wayland session."""

import argparse
from http.client import HTTPException
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument(
    "--output", required=True, help="The dedicated kiosk output on the panel host"
)
parser.add_argument("--server", required=True, help="Private HTTPS STapp origin")
parser.add_argument("--key-file", required=True)
args = parser.parse_args()
if not args.server.startswith("https://"):
    parser.error("Expected a private HTTPS URL")
token = Path(args.key_file).read_text().strip()
awake = threading.Event()


def follow_power():
    request = urllib.request.Request(args.server.rstrip("/") + "/api/faceplate-power",
                                     headers={"Authorization": "Bearer " + token})
    while True:
        try:
            with urllib.request.urlopen(request, timeout=30) as stream:
                for line in stream:
                    if line.strip() == b"data: false":
                        awake.set()
                    elif line.strip() == b"data: true":
                        awake.clear()
        except urllib.error.HTTPError as error:
            with error:
                if error.code == 404:
                    # Older coordinators have no power stream. Keep their capture working.
                    awake.set()
                    time.sleep(60)
                    continue
        except (OSError, HTTPException):
            pass
        awake.clear()
        time.sleep(2)


threading.Thread(target=follow_power, daemon=True).start()
while True:
    awake.wait()
    try:
        data = subprocess.check_output(["grim", "-o", args.output, "-"], timeout=5)
        if not awake.is_set():
            continue
        request = urllib.request.Request(
            args.server.rstrip("/") + "/api/frame",
            data=data,
            headers={"Authorization": "Bearer " + token, "Content-Type": "image/png"},
        )
        with urllib.request.urlopen(request, timeout=5):
            pass
    except (OSError, subprocess.SubprocessError) as exc:
        print("Frame unavailable:", type(exc).__name__, flush=True)
    time.sleep(2)
