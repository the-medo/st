"""Run with python3 -m unittest deploy/paperless/test_mail_policy.py from stapp."""

from pathlib import Path
from contextlib import redirect_stdout
import io
import json
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).parent))
from domain_mail.routing import address_domain, correspondence_domain
from domain_mail.gmail_label import attachment_names, apply, policy


class RoutingTest(unittest.TestCase):
    def test_received_domains_and_new_sender(self):
        for sender in ["Shop <invoices@alza.cz>", "new@new-supplier.example"]:
            self.assertEqual(correspondence_domain(sender, ["me@gmail.com"], [], ["me@gmail.com"]),
                             "alza.cz" if "alza" in sender else "new-supplier.example")

    def test_sent_addresses_aliases_and_multiple_recipients(self):
        self.assertEqual(correspondence_domain("m.e+orders@googlemail.com",
                         ["me@gmail.com", "Shop <sales@alza.cz>", "sales@other.example"],
                         [], ["me@gmail.com"]), "alza.cz")
        self.assertEqual(correspondence_domain("me@gmail.com", ["me@gmail.com"],
                         ["sales@shop.example"], ["me@gmail.com"]), "shop.example")

    def test_domain_safety_and_subdomains(self):
        self.assertIsNone(address_domain("bad@../../etc/passwd"))
        self.assertIsNone(address_domain("bad@invalid..example"))
        self.assertEqual(address_domain("a@Invoices.Alza.CZ"), "invoices.alza.cz")
        self.assertEqual(address_domain("a@bücher.example"), "xn--bcher-kva.example")
        self.assertEqual(correspondence_domain("broken", [], [], []), "unknown-sender")

    def test_nested_attachments_exclude_inline_and_missing_disposition(self):
        payload = {"parts": [
            {"filename": "logo.png", "headers": [{"name": "Content-Disposition", "value": "inline"}]},
            {"filename": "logo2.png"},
            {"parts": [{"filename": "invoice.pdf", "headers": [
                {"name": "Content-Disposition", "value": "attachment; filename=invoice.pdf"}]}]},
        ]}
        self.assertEqual(list(attachment_names(payload)), ["invoice.pdf"])


class LabelApplicationTest(unittest.TestCase):
    def setUp(self):
        self.rule = SimpleNamespace(pk=1, account_id=2, folder="Paperless",
            attachment_type=1, filter_attachment_filename_include="*.pdf",
            filter_attachment_filename_exclude="vop*.pdf", enabled=True)

    def test_only_eligible_unlabeled_messages_get_an_added_label(self):
        class FakeGmail:
            labeled = {"already-labeled"}
            writes = []

            def list_ids(self, query):
                if query.startswith("has:attachment"):
                    return ["already-labeled", "mixed-mail", "terms-only"]
                return list(self.labeled)

            def request(self, path, params=None, body=None):
                if path == "labels":
                    return {"labels": [{"id": "L1", "name": "Paperless"}]}
                self.writes.append(body)
                self.labeled.update(body["ids"])
                return {}

        gmail = FakeGmail()
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            directory = Path(folder)
            (directory / "scan.json").write_text(json.dumps({"policy": policy(self.rule),
                "messages": [{"id": "already-labeled", "keep": ["old.pdf"]},
                             {"id": "mixed-mail", "keep": ["invoice.pdf"]},
                             {"id": "terms-only", "keep": []}]}))
            apply(gmail, self.rule, directory)
            apply(gmail, self.rule, directory)
        self.assertEqual(gmail.writes, [{"ids": ["mixed-mail"], "addLabelIds": ["L1"]}])

    def test_apply_refreshes_mailbox_state_without_including_unreviewed_mail(self):
        class FakeGmail:
            messages = {"inbox": {"INBOX"}, "spam": {"SPAM"}, "trash": {"TRASH"},
                        "draft": {"DRAFT"}, "new-after-preview": {"INBOX"}}
            writes = []

            def list_ids(self, query):
                if query == 'label:"Paperless"':
                    return [mid for mid, labels in self.messages.items() if "L1" in labels]
                if query != "has:attachment -in:spam -in:trash -in:drafts":
                    raise AssertionError(f"Unexpected Gmail search: {query}")
                return [mid for mid, labels in self.messages.items()
                        if not labels & {"SPAM", "TRASH", "DRAFT"}]

            def request(self, path, params=None, body=None):
                if path == "labels":
                    return {"labels": [{"id": "L1", "name": "Paperless"}]}
                self.writes.append(body)
                for mid in body["ids"]:
                    self.messages[mid].update(body["addLabelIds"])
                return {}

        gmail = FakeGmail()
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()):
            directory = Path(folder)
            (directory / "scan.json").write_text(json.dumps({"policy": policy(self.rule),
                "messages": [{"id": mid, "keep": ["invoice.pdf"]}
                             for mid in ("inbox", "spam", "trash", "draft", "deleted")]}))
            apply(gmail, self.rule, directory)
            result = json.loads((directory / "result.json").read_text())
        self.assertEqual(gmail.writes, [{"ids": ["inbox"], "addLabelIds": ["L1"]}])
        self.assertEqual(result["skipped_since_preview"], 4)
        self.assertEqual(result["missing"], 0)

    def test_changed_filters_prevent_application(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            (directory / "scan.json").write_text(json.dumps({"policy": policy(self.rule)}))
            self.rule.filter_attachment_filename_exclude = "different.pdf"
            with self.assertRaisesRegex(RuntimeError, "filters changed"):
                apply(None, self.rule, directory)


if __name__ == "__main__":
    unittest.main()
