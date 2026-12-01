"""Tests for incremental Gmail labeling and interruption recovery."""

from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent))
from domain_mail.auto_label import discover, history_candidates, process_message, synchronize
from domain_mail.gmail_label import GmailError


def rule():
    return SimpleNamespace(pk=1, account_id=2, enabled=False, folder="Paperless",
        attachment_type=1, filter_attachment_filename_include="*.pdf",
        filter_attachment_filename_exclude="vop*.pdf")


class FakeGmail:
    def __init__(self):
        self.messages = {"mixed": {"id": "mixed", "labelIds": ["INBOX", "UNREAD"]},
                         "terms": {"id": "terms", "labelIds": ["INBOX"]},
                         "spam": {"id": "spam", "labelIds": ["SPAM"]}}
        self.writes = []
        self.fail_verification = False
        self.queries = []

    def list_ids(self, query):
        self.queries.append(query)
        return ["mixed", "terms"]

    def request(self, path, params=None, body=None):
        if path == "profile":
            return {"historyId": "100"}
        if path == "history":
            return {"historyId": "101"}
        if path == "labels":
            return {"labels": [{"id": "L1", "name": "Paperless"}]}
        if path == "messages/batchModify":
            self.writes.append(body)
            for mid in body["ids"]:
                self.messages[mid]["labelIds"] += body["addLabelIds"]
            return {}
        mid = path.split("/")[1]
        if self.fail_verification and "L1" in self.messages[mid]["labelIds"]:
            self.fail_verification = False
            raise RuntimeError("simulated connection loss after successful label addition")
        return self.messages[mid]


def classify(message, unused_rule):
    return {"keep": ["invoice.pdf"] if message["id"] == "mixed" else [],
            "excluded": ["VOP.pdf"]}


class AutoLabelTest(unittest.TestCase):
    def test_history_includes_sent_and_rescued_mail_without_label_feedback_loop(self):
        records = [{"messagesAdded": [{"message": {"id": "new"}}],
                    "labelsAdded": [{"message": {"id": "sent"}, "labelIds": ["SENT"]},
                                    {"message": {"id": "ours"}, "labelIds": ["L1"]}],
                    "labelsRemoved": [{"message": {"id": "rescued"}, "labelIds": ["SPAM"]},
                                      {"message": {"id": "manual"}, "labelIds": ["L1"]}]}]
        self.assertEqual(history_candidates(records), {"new", "sent", "rescued"})

    @patch("domain_mail.auto_label.inspect_message", side_effect=classify)
    def test_exact_attachment_decision_and_read_state_preserved(self, unused):
        gmail = FakeGmail()
        self.assertEqual(process_message(gmail, rule(), "mixed", "L1")["outcome"], "labeled")
        self.assertEqual(process_message(gmail, rule(), "terms", "L1")["outcome"], "no_qualifying_attachment")
        self.assertEqual(process_message(gmail, rule(), "spam", "L1")["outcome"], "ignored_folder")
        self.assertEqual(gmail.writes, [{"ids": ["mixed"], "addLabelIds": ["L1"]}])
        self.assertEqual(set(gmail.messages["mixed"]["labelIds"]), {"INBOX", "UNREAD", "L1"})

    @patch("domain_mail.auto_label.inspect_message", side_effect=classify)
    def test_restart_after_label_addition_keeps_pending_and_does_not_repeat_write(self, unused):
        gmail = FakeGmail()
        gmail.fail_verification = True
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            path = Path(folder)
            with self.assertRaisesRegex(RuntimeError, "connection loss"):
                synchronize(gmail, rule(), path, 100000)
            saved = json.loads((path / "state.json").read_text())
            self.assertEqual(saved["history_id"], "100")
            self.assertEqual(saved["pending"], ["mixed", "terms"])
            synchronize(gmail, rule(), path, 100000)
            saved = json.loads((path / "state.json").read_text())
            self.assertEqual(saved["pending"], [])
            self.assertEqual(saved["last_success"]["outcomes"],
                             {"already_labeled": 1, "no_qualifying_attachment": 1})
        self.assertEqual(len(gmail.writes), 1)

    def test_expired_history_uses_last_successful_poll_with_overlap(self):
        gmail = FakeGmail()
        original = gmail.request
        def request(path, params=None, body=None):
            if path == "history":
                raise GmailError(404, [])
            return original(path, params, body)
        gmail.request = request
        found, cursor, mode = discover(gmail,
            {"history_id": "old", "since": 100, "last_poll_at": 200000}, "Paperless", 300000)
        self.assertEqual((found, cursor, mode), ({"mixed", "terms"}, "100", "catch_up"))
        self.assertIn("after:113600", gmail.queries[0])


if __name__ == "__main__":
    unittest.main()
