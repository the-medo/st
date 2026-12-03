"""Record the property helper's input inside an isolated daemon test."""
import json
import os
from pathlib import Path
import sys

assert sys.argv[1:] == ["rpc"]
request = json.load(sys.stdin)
root = Path(os.environ["STAPP_DATA"])
with (root / "helper-requests.jsonl").open("a") as out:
    print(json.dumps(request), file=out)
op = request["op"]
if request.get("prompt") == "Reject this synthetic request":
    print(json.dumps({"error": "Synthetic builder unavailable"}))
    sys.exit(1)
if op == "replay":
    ident = request.get("id", "00000000-0000-0000-0000-000000000033")
    print(json.dumps({"id": ident, "revision":"abc", "target":"shed",
                      "url":f"https://replay.example.invalid/?house=map&replay={ident}"}))
elif op in ("query", "status", "steer"):
    job = {"id": request.get("id"), "status": "queued", "model": "fixture", "device": request["device"]}
    if op == "status" and request.get("id") == "00000000-0000-0000-0000-000000000001":
        job.update(status="failed", error="Synthetic build failed")
    if op == "status" and (root / "builder-plan").is_file():
        job.update(status="designing", proposal=(root / "builder-plan").read_text())
    print(json.dumps(job))
else:
    print(json.dumps({"revision": "synthetic", "url": "/?house=map"}))
