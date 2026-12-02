from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from unittest.mock import Mock

from sm_manager.server import handler_for
from sm_manager.wren import WrenHTTPError
from sm_manager.wren_offsets import WrenOffsets, ORDERS, ORDER


def response(dry_run=True):
    return {"id": None if dry_run else "ch_fixture", "dryRun": dry_run,
            "amountCharged": 2300, "currency": "eur", "tons": 1}


class WrenOffsetTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.token = root / "token"
        self.token.write_text("personal-fixture")
        self.request = Mock()
        self.ledger = WrenOffsets(root / "ledger.sqlite", self.token, self.request)

    def test_summary_is_local_and_duplicates_across_restart_are_safe(self):
        self.assertEqual(self.ledger.summary(), {"connected": True, "history": [], "pending": False, "tokensPerTonne": 5_000_000_000})
        self.request.assert_not_called()
        self.request.side_effect = [response(), response(), response(), response(False)]
        quote = self.ledger.quote()
        other = self.ledger.quote()
        self.assertEqual(self.ledger.confirm(quote["id"]), {"state": "paid"})
        self.assertEqual(self.request.call_args.args[2], {
            **ORDER, "dryRun": False, "note": "S.T. token activity " + quote["id"],
        })
        reopen = WrenOffsets(self.ledger.path, self.token, self.request)
        self.assertEqual(reopen.confirm(quote["id"]), {"state": "paid"})
        with self.assertRaises(ValueError):
            reopen.confirm(other["id"])
        self.assertEqual(self.request.call_count, 4)
        self.assertEqual(reopen.summary()["history"][0]["amount"], 2300)
        self.assertEqual(reopen.summary()["history"][0]["currency"], "EUR")

    def test_existing_usd_allocations_keep_their_amounts_alongside_paid_invoice_lines(self):
        with self.ledger.db() as db:
            db.execute("DROP TABLE offset_invoices")  # Schema used before invoice amounts were saved.
            db.executemany("INSERT INTO offsets VALUES (?, 'paid', ?, 1, 'fixture', ?, 'USD', ?)", [
                ("offset-a", "2025-02-01", 1800, "receipt-a"),
                ("offset-b", "2025-03-01", 2500, "receipt-b"),
            ])
        reopen = WrenOffsets(self.ledger.path, self.token, self.request)
        self.assertEqual([row["invoiceEurCents"] for row in reopen.summary()["history"]], [None, None])
        with reopen.db() as db:
            db.execute("INSERT INTO offset_invoices(offset_id, eur_cents) VALUES ('offset-b', 1995)")
        again = WrenOffsets(self.ledger.path, self.token, self.request)
        self.assertEqual(again.summary()["history"], [
            {"day": "2025-03-01", "amount": 2500, "currency": "USD", "invoiceEurCents": 1995},
            {"day": "2025-02-01", "amount": 1800, "currency": "USD", "invoiceEurCents": None},
        ])
        self.request.assert_not_called()

    def test_price_change_expiry_and_token_rotation_require_a_fresh_quote(self):
        self.request.side_effect = [response(), {**response(), "amountCharged": 2400}]
        key = self.ledger.quote()["id"]
        with self.assertRaisesRegex(ValueError, "price has changed"):
            self.ledger.confirm(key)
        self.token.write_text("different-account")
        with self.assertRaisesRegex(ValueError, "expired"):
            self.ledger.confirm(key)
        self.token.write_text("personal-fixture")
        with self.ledger.db() as db:
            db.execute("UPDATE offsets SET created=0")
        with self.assertRaisesRegex(ValueError, "expired"):
            self.ledger.confirm(key)
        self.assertEqual(self.request.call_count, 2)

    def test_racing_confirmations_only_submit_one_order(self):
        started, release = Event(), Event()
        posts = []

        def send(token, path, body):
            if body["dryRun"]:
                return response()
            posts.append(body)
            started.set()
            release.wait(5)
            return response(False)
        self.request.side_effect = send
        key = self.ledger.quote()["id"]
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.ledger.confirm, key)
            try:
                self.assertTrue(started.wait(5))
                self.assertEqual(self.ledger.confirm(key), {"state": "pending"})
                with self.assertRaisesRegex(ValueError, "awaiting"):
                    self.ledger.quote()
            finally:
                release.set()
            self.assertEqual(first.result(), {"state": "paid"})
        self.assertEqual(len(posts), 1)

    def test_lost_response_reconciles_using_only_the_tagged_purchase(self):
        self.request.side_effect = [response(), response(), TimeoutError()]
        key = self.ledger.quote()["id"]
        self.assertEqual(self.ledger.confirm(key), {"state": "pending"})
        self.assertEqual(self.ledger.confirm(key), {"state": "pending"})
        orders = {"offsetOrders": [{"note": "unrelated", "stripe_charge_id": "unrelated"}],
                  "uncertifiedOffsetOrders": [{"note": "S.T. token activity " + key, "stripe_charge_id": "ch_ours"}]}
        receipts = {"purchases": [{"stripeChargeId": "unrelated", "totalAmountPaidByCustomer": 9000},
                                  {"stripeChargeId": "ch_ours", "totalAmountPaidByCustomer": 2500}]}
        with self.ledger.db() as db:
            db.execute("UPDATE offsets SET created=0")
        self.request.side_effect = [orders, receipts]
        summary = self.ledger.summary()
        self.assertFalse(summary["pending"])
        self.assertEqual([(r["amount"], r["currency"]) for r in summary["history"]], [(2500, "USD")])
        self.assertEqual([c.args[1:] for c in self.request.call_args_list[-2:]], [(ORDERS,), ("/api/purchases",)])

    def test_explicit_decline_allows_new_quote_and_sandbox_cannot_charge(self):
        self.request.side_effect = [response(), response(), WrenHTTPError(402, ORDERS), response()]
        key = self.ledger.quote()["id"]
        with self.assertRaisesRegex(ValueError, "declined"):
            self.ledger.confirm(key)
        self.assertFalse(self.ledger.summary()["pending"])
        self.assertNotEqual(key, self.ledger.quote()["id"])
        self.token.write_text("wren_test_fixture")
        self.assertFalse(self.ledger.summary()["connected"])
        with self.assertRaisesRegex(ValueError, "personal"):
            self.ledger.quote()
        self.assertEqual(self.request.call_count, 4)

    def test_http_routes_require_private_host_and_wren_session(self):
        config = {"allowed_hosts": ["127.0.0.1", "public.example"], "port": 0}
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(None, config, github=Mock(), wren_offsets=self.ledger))
        config["port"] = server.server_port
        thread = Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def call(method, path, body=None, headers=None):
            with closing(HTTPConnection("127.0.0.1", server.server_port)) as conn:
                conn.request(method, path, json.dumps(body) if body is not None else None,
                             {"Content-Type": "application/json", **(headers or {})})
                res = conn.getresponse()
                return res.status, json.load(res)
        self.assertEqual(call("GET", "/api/wren", headers={"Host": "public.example"})[0], 403)
        status, data = call("GET", "/api/wren")
        self.assertEqual(status, 200)
        session = {"X-SM-Token": data["token"]}
        self.assertNotIn("personal-fixture", str(data))
        self.assertEqual(call("POST", "/api/wren/quote", {})[0], 403)
        self.assertEqual(call("POST", "/api/wren/quote", {}, {**session, "Origin": "https://foreign.example"})[0], 403)
        self.assertEqual(call("POST", "/api/wren/offset", {"tons": 5}, session)[0], 400)
        self.request.return_value = response()
        status, quote = call("POST", "/api/wren/quote", {}, session)
        self.assertEqual(status, 200)
        self.assertEqual(quote["amount"], 2300)
        self.request.assert_called_once_with("personal-fixture", ORDERS, {**ORDER, "dryRun": True})
