from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import Mock

from sm_manager.server import handler_for
from sm_manager.wren import WrenHTTPError
from sm_manager.wren_history import CHECK_SECONDS, DAY_SECONDS, WrenHistory, WrenUnavailable, summarize
from sm_manager.wren_offsets import WrenOffsets


def order(charge, source, tons, project, created="2026-10-15T10:00:00.000Z"):
    return {"stripe_charge_id": charge, "source": source, "tons": tons, "project_id": project, "created_at": created}


ORDERS = {
    "stats": {"totalTons": 4.5, "approximateTreesSavedPerYearEquivalent": 3.5,
              "approximateMilesDrivenEquivalent": 100.0, "approximateFlightsTakenEquivalent": 2.0},
    "offsetOrders": [
        order("ch_sub", "subscription", 0.5, 25, "2025-03-01T12:00:00.000Z"),
        order("ch_mixed", "one-off", 0.75, 25),
        order("ch_mixed", "one-off", 0.25, 53),
        order("ch_mixed", "custom-duration", 0.5, 46),
        order("ch_flight", "flight", 2.0, 20),
        order("ch_other", "public-api", 0.5, 99),
    ],
    "uncertifiedOffsetOrders": [order("ch_sub", "subscription", 0.1, 13)],
}
PURCHASES = {"purchases": [
    {"createdAt": "2025-03-01T12:00:00.000Z", "stripeChargeId": "ch_sub", "totalTons": 0.5,
     "totalAmountPaidByCustomer": 1250, "certificateUrl": "https://www.wren.co/certificate/sub"},
    {"createdAt": "2026-10-15T10:00:00.000Z", "stripeChargeId": "ch_mixed", "totalTons": 1.5,
     "totalAmountPaidByCustomer": 3750, "certificateUrl": "javascript:alert(1)"},
    {"createdAt": "2026-08-06T09:00:00.000Z", "stripeChargeId": "ch_flight", "totalTons": 2.0,
     "totalAmountPaidByCustomer": 5000, "certificateUrl": "https://www.wren.co/certificate/flight"},
]}
PORTFOLIOS = {"portfolios": [
    {"id": 7, "projects": [{"id": 20, "name": "Another portfolio"}]},
    {"id": 12, "projects": [
        {"id": 25, "name": "Adipic acid nitrous oxide abatement"}, {"id": 53, "name": "Adipic acid nitrous oxide abatement"},
        {"id": 46, "name": "Landfill methane abatement "}, {"id": 99, "name": "Brand new project"},
    ]},
]}


def wren(token, path):
    return {"/api/offset-orders": ORDERS, "/api/purchases": PURCHASES, "/api/portfolios": PORTFOLIOS}[path]


class SummaryTests(unittest.TestCase):
    def test_groups_purchases_by_reason_and_links_known_project_pages(self):
        summary = summarize(ORDERS, PURCHASES, PORTFOLIOS, {"ch_mixed"})
        self.assertEqual(summary["since"], "2025-03-01")
        self.assertEqual(summary["tons"], 4.5)
        self.assertAlmostEqual(summary["inProgressTons"], 0.1)
        self.assertAlmostEqual(summary["equivalents"]["kmDriven"], 160.9344)
        self.assertEqual(summary["paidUsdCents"], 10000)
        self.assertEqual(summary["years"], [
            {"year": "2025", "tons": {"subscription": 0.5}},
            {"year": "2026", "tons": {"tokens": 1.0, "custom": 0.5, "flight": 2.0, "other": 0.5}},
        ])
        self.assertEqual(summary["months"], [
            {"month": "2025-03", "tons": {"subscription": 0.5}},
            {"month": "2026-10", "tons": {"tokens": 1.0, "custom": 0.5, "flight": 2.0, "other": 0.5}},
        ])
        self.assertEqual([p["day"] for p in summary["purchases"]], ["2026-10-15", "2026-08-06", "2025-03-01"])
        mixed = summary["purchases"][0]
        self.assertEqual(mixed["kinds"], ["tokens", "custom"])
        self.assertIsNone(mixed["certificate"])
        self.assertEqual(summary["purchases"][1]["certificate"], "https://www.wren.co/certificate/flight")
        # Both Adipic acid projects share one Wren page; a project without a known page has no link.
        self.assertEqual(summary["projects"], [
            {"name": "Adipic acid nitrous oxide abatement", "tons": 1.5, "url": "https://www.wren.co/projects/adipic-acid"},
            {"name": "Landfill methane abatement", "tons": 0.5, "url": "https://www.wren.co/projects/landfill-methane-abatement"},
            {"name": "Brand new project", "tons": 0.5, "url": None},
        ])
        # Project 20 is only in another portfolio, so it counts as an earlier project.
        self.assertEqual(summary["earlierProjectsTons"], 2.0)

    def test_without_ledger_receipts_manual_purchases_are_other(self):
        summary = summarize(ORDERS, PURCHASES, PORTFOLIOS, set())
        self.assertEqual(summary["years"][1]["tons"], {"other": 1.5, "custom": 0.5, "flight": 2.0})


class HistoryTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = self.root = Path(folder.name)
        self.token = root / "token"
        self.token.write_text("personal-fixture")
        self.offsets = WrenOffsets(root / "ledger.sqlite", self.token, Mock())
        self.request = Mock(side_effect=wren)
        self.now = 1000.0
        self.saved = root / "data/wren-history.json"
        self.history = self.started()

    def started(self):
        return WrenHistory(self.offsets, self.saved, self.request, clock=lambda: self.now)

    def paid(self, receipt):
        with self.offsets.db() as db:
            db.execute("INSERT INTO offsets VALUES (?, 'paid', '2026-10-15', 1, 'a', 2300, 'EUR', ?)", (receipt, receipt))

    def test_reads_are_cached_and_a_new_receipt_starts_a_fresh_read(self):
        self.assertEqual(self.history.get()["updated"], 1000.0)
        self.now += 30
        self.history.get()
        self.history.get(refresh=True)
        self.assertEqual(self.request.call_count, 3)
        self.now += 60
        self.history.get(refresh=True)
        self.assertEqual(self.request.call_count, 6)
        self.paid("ch_mixed")
        self.assertIn("tokens", self.history.get()["years"][1]["tons"])
        self.assertEqual(self.request.call_count, 9)
        self.request.assert_called_with("personal-fixture", "/api/portfolios")

    def test_wren_outage_serves_the_last_read_and_reports_without_one(self):
        self.request.side_effect = WrenHTTPError(500, "/api/offset-orders")
        with self.assertRaises(WrenUnavailable):
            self.history.get()
        self.request.side_effect = wren
        self.history.get()
        self.now += DAY_SECONDS
        self.request.side_effect = OSError("offline")
        stale = self.history.get()
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["updated"], 1000.0)

    def test_the_reading_is_saved_privately_and_kept_for_a_day_across_restarts(self):
        first = self.history.get()
        self.assertEqual(self.saved.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("personal-fixture", self.saved.read_text())
        self.now += DAY_SECONDS - 1
        self.assertEqual(self.started().get(), first)
        self.assertEqual(self.request.call_count, 3)
        self.now += 1
        restarted = self.started()
        self.assertEqual(restarted.get()["updated"], self.now)
        self.assertEqual(self.request.call_count, 6)
        self.token.write_text("another-account")
        self.started().get()
        self.assertEqual(self.request.call_count, 9)

    def test_an_unreadable_saved_reading_is_ignored(self):
        self.saved.parent.mkdir()
        self.saved.write_text("{not json")
        with self.assertLogs(level="WARNING"):
            history = self.started()
        self.assertEqual(history.get()["tons"], 4.5)
        self.assertEqual(self.started().get()["tons"], 4.5)
        self.assertEqual(self.request.call_count, 3)

    def test_background_job_checks_hourly_and_survives_an_outage(self):
        waits = []
        self.history.stop.wait = lambda seconds: waits.append(seconds) or self.history.stop.set()
        self.request.side_effect = OSError("offline")
        with self.assertLogs(level="WARNING"):
            self.history.run()
        self.assertEqual(waits, [CHECK_SECONDS])
        self.history.stop.clear()
        self.request.side_effect = wren
        self.history.run()
        self.assertTrue(self.saved.exists())
        self.assertEqual(waits, [CHECK_SECONDS, CHECK_SECONDS])

    def test_sandbox_or_missing_token_is_not_connected(self):
        self.token.write_text("wren_test_fixture")
        self.assertEqual(self.history.get(), {"connected": False})
        self.token.unlink()
        self.assertEqual(self.history.get(), {"connected": False})
        self.history.stop.wait = lambda seconds: self.history.stop.set()
        self.history.run()
        self.request.assert_not_called()
        self.assertFalse(self.saved.exists())

    def test_route_is_owner_only_and_reports_outages(self):
        config = {"allowed_hosts": ["127.0.0.1", "public.example"], "port": 0}
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler_for(
            None, config, github=Mock(), wren_offsets=self.offsets, wren_history=self.history))
        config["port"] = server.server_port
        thread = Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

        def call(path, host=None):
            with closing(HTTPConnection("127.0.0.1", server.server_port)) as conn:
                conn.request("GET", path, headers={"Host": host} if host else {})
                res = conn.getresponse()
                return res.status, json.load(res)
        self.assertEqual(call("/api/wren/history", "public.example")[0], 403)
        self.request.assert_not_called()
        self.request.side_effect = OSError("offline")
        self.assertEqual(call("/api/wren/history"), (503, {"error": "Could not read your Wren history. Try again in a few minutes."}))
        self.request.side_effect = wren
        status, data = call("/api/wren/history?refresh=1")
        self.assertEqual(status, 200)
        self.assertEqual(data["tons"], 4.5)
        self.assertNotIn("personal-fixture", json.dumps(data))
        self.assertEqual(call("/api/wren/unknown")[0], 404)


if __name__ == "__main__":
    unittest.main()
