"""Decide whether speech after a room invitation addresses the assistant."""

import json
import os
import sys
from routing import ROUTER

BACKGROUND = "Unrelated speech such as television dialogue, or unintelligible audio."
SPECIFIC_QUESTION = {
    "continue": "Answers the specific question (including yes, no, ano, ne), makes a correction, or gives a new instruction.",
    "close": "Signs off for the whole conversation (for example, that’s all, nic dalšího, už nic) or asks S.T. to stop listening.",
    "background": BACKGROUND,
}
MORE_HELP = {
    "continue": "Wants more help, makes a request, or gives a correction.",
    "close": "Declines the offer of more help (even just no) or ends the conversation.",
    "background": BACKGROUND,
}
INSTRUCTIONS = "Classify the full reply in the context of S.T.'s spoken invitation."


def decide(mode, previous, text, router=ROUTER):
    if not text.strip() or os.getenv("STAPP_ROUTER") == "disabled":
        return "background"
    context = json.dumps({"mode": mode, "invitation": previous, "reply": text}, ensure_ascii=False)

    def finish(reason, **result):
        if reason == "classified":
            return result["raw_choice"]
        # Uncertain or unavailable classification closes hands-free capture.
        return "background"

    return router.choose(
        "reply",
        context,
        INSTRUCTIONS,
        MORE_HELP if mode == "anything_else" else SPECIFIC_QUESTION,
        {"minimum_probability": 0.6, "minimum_margin": 0.12},
        finish,
    )


if __name__ == "__main__":
    message = json.load(sys.stdin)
    print(decide(message["mode"], message["previous"], message["text"]))
