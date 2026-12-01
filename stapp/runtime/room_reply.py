"""Decide whether speech after a room invitation addresses the assistant."""

import json
import os
import re
import sys
from routing import ROUTER

CHOICES = {
    "continue": "Answers the question or asks S.T. to do or explain something, including a correction.",
    "close": "Ends the conversation or declines the offer of more help without making a request.",
    "background": "Unrelated speech such as television dialogue, or unintelligible audio.",
}
INSTRUCTIONS = (
    "Decide how to handle the reply to the preceding spoken invitation. "
    "A negative answer to a specific question is still an answer. "
    "A refusal followed by an instruction is a continuation."
)
SIGNOFFS = {
    "that's all",
    "that is all",
    "okay that's all",
    "ok that's all",
    "that's it",
    "nothing else",
    "stop listening",
    "that will be all",
    "to je vše",
    "to je všechno",
    "už nic",
    "přestaň poslouchat",
}
NEGATIVES = {"no", "nope", "no thanks", "no thank you", "ne", "ne díky", "ne děkuji"}


def decide(mode, previous, text, router=ROUTER):
    words = " ".join(re.findall(r"[^\W_]+(?:'[^\W_]+)*", text.casefold().replace("’", "'")))
    if not words or words in SIGNOFFS or (mode == "anything_else" and words in NEGATIVES):
        return "close"
    if words in NEGATIVES or words in {"yes", "yeah", "ano", "jo"}:
        return "continue"
    if os.getenv("STAPP_ROUTER") == "disabled":
        return "background"
    context = json.dumps({"invitation": previous, "reply": text}, ensure_ascii=False)

    def finish(reason, **result):
        if reason == "classified":
            return result["raw_choice"]
        # Uncertain or unavailable classification closes hands-free capture.
        return "background"

    return router.choose(
        "reply",
        context,
        INSTRUCTIONS,
        CHOICES,
        {"minimum_probability": 0.6, "minimum_margin": 0.12},
        finish,
    )


if __name__ == "__main__":
    message = json.load(sys.stdin)
    print(decide(message["mode"], message["previous"], message["text"]))
