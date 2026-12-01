"""Evaluate room reply decisions with synthetic transcripts and the coordinator credential."""

import json
import statistics
import sys
import time
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parents[1] / "runtime"))
from room_reply import decide
from routing import Router


class MeasuredRouter(Router):
    def _request(self, account, token, body):
        self.requested = True
        return super()._request(account, token, body)

    def choose(self, key, state, instructions, criteria, policy, finish):
        def record(reason, **result):
            self.reason = reason
            self.raw_choice = result.get("raw_choice")
            return finish(reason, **result)

        return super().choose(key, state, instructions, criteria, policy, record)


def main():
    router = MeasuredRouter()
    rows = []
    lines = (here / "room-replies.jsonl").read_text().splitlines()
    lines.extend((here / "room-short-replies.jsonl").read_text().splitlines())
    for line in lines:
        case = json.loads(line)
        router.reason = "skipped"
        router.requested = False
        router.raw_choice = None
        started = time.monotonic()
        result = decide(case["mode"], case["invitation"], case["reply"], router)
        rows.append(
            dict(
                case,
                result=result,
                reason=router.reason,
                raw=router.raw_choice,
                requested=router.requested,
                ms=round(1000 * (time.monotonic() - started), 2),
            )
        )

    remote = [r for r in rows if r["requested"]]
    latencies = sorted(r["ms"] for r in remote)
    languages = sorted({r["language"] for r in rows})
    summary = {
        "cases": len(rows),
        "correct": sum(r["result"] == r["expected"] for r in rows),
        "raw_remote_correct": sum(r["raw"] == r["expected"] for r in remote),
        "remote_calls": len(remote),
        "fallbacks": sum(r["reason"] != "classified" for r in rows),
        "accepted_errors": [
            r for r in remote if r["reason"] == "classified" and r["result"] != r["expected"]
        ],
        "remote_p50_ms": statistics.median(latencies) if latencies else None,
        "remote_p95_ms": statistics.quantiles(latencies, n=100, method="inclusive")[94]
        if len(latencies) > 1
        else None,
        "by_language": {
            lang: {
                "correct": sum(r["result"] == r["expected"] for r in rows if r["language"] == lang),
                "cases": sum(r["language"] == lang for r in rows),
            }
            for lang in languages
        },
    }
    print(json.dumps({"summary": summary, "cases": rows}, indent=2, ensure_ascii=False))
    passed = (
        len(remote) == len(rows) and summary["correct"] == len(rows) and not summary["fallbacks"]
    )
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
