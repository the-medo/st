"""Incrementally label new Gmail documents using the live Paperless rule.

The history checkpoint and pending IDs are committed together before processing.
An interrupted run resumes pending work; adding a label twice is harmless.
Only metadata is fetched, and only the configured label can be added.
"""

import argparse
from collections import Counter
import fcntl
import json
import os
from pathlib import Path
import time

from .gmail_label import Gmail, GmailError, inspect_message, payload_fields, policy, private_json

HISTORY_FIELDS = (
    "history(id,messagesAdded(message(id)),"
    "labelsAdded(message(id),labelIds),labelsRemoved(message(id),labelIds)),"
    "nextPageToken,historyId"
)


def history_candidates(history):
    ids = set()
    for record in history:
        ids.update(item["message"]["id"] for item in record.get("messagesAdded", []))
        for item in record.get("labelsAdded", []):
            if set(item.get("labelIds", [])) & {"INBOX", "SENT"}:
                ids.add(item["message"]["id"])
        for item in record.get("labelsRemoved", []):
            if set(item.get("labelIds", [])) & {"SPAM", "TRASH", "DRAFT"}:
                ids.add(item["message"]["id"])
    return ids


def discover(gmail, state, folder, now):
    if state.get("history_id"):
        params = {"startHistoryId": state["history_id"], "maxResults": 500,
                  "fields": HISTORY_FIELDS}
        candidates = set()
        try:
            while True:
                page = gmail.request("history", params)
                candidates.update(history_candidates(page.get("history", [])))
                cursor = page["historyId"]
                if not page.get("nextPageToken"):
                    return candidates, cursor, "history"
                params["pageToken"] = page["nextPageToken"]
        except GmailError as error:
            if error.status != 404:
                raise
            # Google expires old history cursors. Recover from the last poll
            # with a day's overlap, keeping any previously saved pending IDs.
    profile = gmail.request("profile", {"fields": "historyId"})
    since = int(state.get("last_poll_at", state["since"])) - 86400
    query = (f'has:attachment after:{max(0, since)} '
             f'-in:spam -in:trash -in:drafts -label:"{folder}"')
    return set(gmail.list_ids(query)), profile["historyId"], "catch_up"


def process_message(gmail, rule, mid, label_id):
    try:
        labels = gmail.request("messages/" + mid,
                               {"format": "minimal", "fields": "id,labelIds"})
    except GmailError as error:
        if error.status == 404:
            return {"id": mid, "outcome": "gone"}
        raise
    current = set(labels.get("labelIds", []))
    if label_id in current:
        return {"id": mid, "outcome": "already_labeled"}
    if current & {"SPAM", "TRASH", "DRAFT"}:
        return {"id": mid, "outcome": "ignored_folder"}
    message = gmail.request("messages/" + mid,
                            {"format": "full", "fields": payload_fields()})
    # Recheck labels after loading metadata, in case a message moved meanwhile.
    if set(message.get("labelIds", [])) & {"SPAM", "TRASH", "DRAFT"}:
        return {"id": mid, "outcome": "ignored_folder"}
    inspected = inspect_message(message, rule)
    result = {"id": mid, "kept_attachments": len(inspected["keep"]),
              "excluded_attachments": len(inspected["excluded"])}
    if not inspected["keep"]:
        return {**result, "outcome": "no_qualifying_attachment"}
    gmail.request("messages/batchModify", body={"ids": [mid], "addLabelIds": [label_id]})
    verified = gmail.request("messages/" + mid,
                             {"format": "minimal", "fields": "id,labelIds"})
    if label_id not in verified.get("labelIds", []):
        raise RuntimeError("Gmail label verification failed; message remains pending for retry")
    return {**result, "outcome": "labeled"}


def synchronize(gmail, rule, directory, since):
    state_path = directory / "state.json"
    state = json.loads(state_path.read_text()) if state_path.exists() else {
        "since": since, "rule_id": rule.pk, "account_id": rule.account_id,
        "pending": [], "recent": [], "total_labeled": 0,
    }
    if state["rule_id"] != rule.pk or state["account_id"] != rule.account_id:
        raise RuntimeError("State belongs to a different mail rule/account")
    labels = gmail.request("labels", {"fields": "labels(id,name)"})["labels"]
    label_id = next(x["id"] for x in labels if x["name"] == rule.folder)
    now = time.time()
    candidates, cursor, mode = discover(gmail, state, rule.folder, now)
    state.update({"pending": sorted(set(state["pending"]) | candidates),
                  "history_id": cursor, "last_poll_at": now, "policy": policy(rule)})
    private_json(state_path, state)
    counts = Counter()
    for mid in list(state["pending"]):
        result = process_message(gmail, rule, mid, label_id)
        counts[result["outcome"]] += 1
        state["pending"].remove(mid)
        state["recent"] = (state["recent"] + [{**result, "checked_at": time.time()}])[-1000:]
        state["total_labeled"] += result["outcome"] == "labeled"
        private_json(state_path, state)
    summary = {"completed_at": time.time(), "mode": mode,
               "examined": sum(counts.values()), "outcomes": dict(counts),
               "total_labeled": state["total_labeled"], "pending": len(state["pending"]),
               "import_rule_enabled": rule.enabled}
    state["last_success"] = summary
    private_json(state_path, state)
    private_json(directory / "status.json", summary)
    print(json.dumps(summary), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rule-id", required=True, type=int)
    parser.add_argument("--state-dir", required=True, type=Path)
    parser.add_argument("--since", required=True, type=int,
                        help="Initial catch-up start as Unix seconds; one day of overlap is added")
    args = parser.parse_args()
    os.umask(0o077)
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "paperless.settings")
    import django
    django.setup()
    from paperless_mail.models import MailRule
    rule = MailRule.objects.select_related("account").get(pk=args.rule_id)
    if rule.attachment_type != MailRule.AttachmentProcessing.ATTACHMENTS_ONLY:
        raise RuntimeError("Only explicit-attachment rules are supported")
    args.state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (args.state_dir / "operation.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        synchronize(Gmail(rule.account), rule, args.state_dir, args.since)


if __name__ == "__main__":
    main()
