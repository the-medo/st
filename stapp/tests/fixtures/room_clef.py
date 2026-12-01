"""Run the production reply decision with recorded requests and scripted Clef responses."""

import json
import os
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime"))
from room_reply import decide
from routing import Router


def respond(account, token, body):
    data = Path(os.environ["STAPP_DATA"])
    request = json.loads(body)
    assert request["model"] == "clef-flash" and "reply" in request["questions"]
    state = json.loads(request["state"])
    with (data / "clef-requests.jsonl").open("a") as log:
        log.write(json.dumps(state) + "\n")
    choice = json.loads((data / "clef-responses.json").read_text())[state["invitation"]]
    probabilities = {
        label: float(label == choice) for label in request["questions"]["reply"]["criteria"]
    }
    return {"answers": {"reply": {"choice": choice, "probabilities": probabilities}}}


if __name__ == "__main__":
    message = json.load(sys.stdin)
    router = Router()
    with (
        patch.object(router, "credentials", return_value=("fixture", "fixture", b"fixture")),
        patch.object(router, "_request", side_effect=respond),
    ):
        print(decide(message["mode"], message["previous"], message["text"], router))
