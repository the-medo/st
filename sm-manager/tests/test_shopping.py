import datetime as dt
import json
import tempfile
import threading
import unittest
import uuid
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from unittest.mock import Mock

from sm_manager.server import handler_for
from sm_manager.shopping.ledger import Conflict, Ledger, rohlik_receipt
from sm_manager.shopping.rohlik import ImportFailure
from sm_manager.shopping.sync import fill_photos, month_orders


def sample(oid=1, when="2025-07-01T01:00:00+0200"):
    return {
        "id": oid,
        "orderTime": when,
        "state": "DELIVERED",
        "totalPrice": 187.5,
        "items": [
            {
                "name": "Milk",
                "id": 9,
                "quantity": 3,
                "textualAmount": "500 ml",
                "totalPrice": 45,
                "unit": "l",
                "currency": "CZK",
            },
            {
                "name": "Fruit",
                "id": 10,
                "quantity": 2,
                "textualAmount": "1 kg",
                "totalPrice": 100,
                "unit": "kg",
            },
            {"name": "Unavailable", "id": 11, "quantity": 0, "totalPrice": 0},
        ],
        "warrantyInfo": {
            "enabledData": [{"productId": 10, "weighted": True, "totalWeight": 1.82}]
        },
        "priceComposition": {"delivery": {"amount": 42.5}},
    }


class ShoppingTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.ledger = Ledger(self.dir.name)

    def test_receipt_uses_historical_totals_weight_and_civil_date(self):
        r = rohlik_receipt(sample())
        self.assertEqual(
            (r["date"], r["total"], r["charges"]["delivery"]),
            ("2025-07-01", 18750, 4250),
        )
        self.assertEqual(
            [(i["qty"], i["unit"], i["amount"]) for i in r["lines"]],
            [(1.5, "L", 4500), (1.82, "kg", 10000)],
        )

    def test_import_splits_cap_and_uses_utc_for_boundary_counts(self):
        raw = [sample(i, f"2025-06-{i:02}T12:00:00+0200") for i in range(1, 17)] + [
            sample(99)
        ]

        class Client:
            def call(self, tool, **args):
                def match(o):
                    date = (
                        dt.datetime.fromisoformat(o["orderTime"])
                        .astimezone(dt.UTC)
                        .date()
                        .isoformat()
                    )
                    return args["date_from"] <= date < args["date_to"]

                return {"orders": [o for o in raw if match(o)][:15]}

        first, last = dt.date(2025, 6, 1), dt.date(2025, 6, 30)
        rows = list(month_orders(Client(), first, last, 17))
        self.assertEqual(len(rows), 17)
        self.assertEqual(rows[-1]["date"], "2025-07-01")
        with self.assertRaises(ImportFailure):
            month_orders(Client(), first, last, 18)

    def test_photos_match_receipt_sku_and_resume_after_a_completed_lookup(self):
        receipt = rohlik_receipt(sample())
        with self.ledger.connect() as db:
            db.execute(
                "INSERT INTO receipts VALUES (?,?,?)",
                (receipt["id"], receipt["date"], json.dumps(receipt)),
            )
        client = Mock()
        path = "/images/grocery/products/fixture.jpg"
        # A sponsored result for a similarly named product must not become the receipt photo.
        products = [
            {"productId": 99, "imgPath": path},
            {"productId": 9, "imgPath": path},
        ]
        client.call.return_value = {
            "results": [
                {"query": {"keyword": "Milk"}, "products": products},
                {"query": {"keyword": "Fruit"}, "products": products},
            ]
        }
        fill_photos(client, self.ledger, lambda _: None)
        fill_photos(client, self.ledger, lambda _: None)
        client.call.assert_called_once()
        lines = self.ledger.snapshot("all")["receipts"][0]["lines"]
        self.assertEqual(lines[0]["image"], "https://cdn.rohlik.cz" + path)
        self.assertIsNone(lines[1]["image"])

    def test_manual_retry_and_shared_rule_revision(self):
        payload = {
            "id": str(uuid.uuid4()),
            "date": "2025-10-12",
            "merchant": "Card shop",
            "lines": [
                {
                    "name": "Star Wars booster",
                    "qty": 2,
                    "price": "119.90",
                    "unit": "pack",
                }
            ],
        }
        self.ledger.add(payload)
        self.ledger.add(payload)
        with self.assertRaises(Conflict):
            self.ledger.add(dict(payload, merchant="Other"))
        self.assertEqual(
            [r["total"] for r in self.ledger.snapshot("2025")["receipts"]], [23980]
        )
        self.assertEqual(
            self.ledger.snapshot("all")["receipts"],
            self.ledger.snapshot("2025")["receipts"],
        )
        args = {
            "version": 0,
            "action": "create",
            "categoryId": "trading",
            "text": "Trading cards",
        }
        self.assertEqual(self.ledger.category_action(args)["version"], 1)
        self.assertEqual(self.ledger.category_action(args)["version"], 1)
        rule = {
            "version": 1,
            "action": "match",
            "categoryId": "trading",
            "text": "Star Wars",
        }
        self.ledger.category_action(rule)
        with self.assertRaises(Conflict):
            self.ledger.category_action(dict(rule, text="Different"))
        self.assertEqual(
            self.ledger.snapshot("2025")["rules"][0]["categoryId"], "trading"
        )

    def test_owner_access_and_write_token(self):
        server = ThreadingHTTPServer(
            ("127.0.0.1", 0),
            handler_for(
                None,
                {
                    "data_dir": self.dir.name,
                    "allowed_hosts": ["127.0.0.1", "preview.test"],
                    "port": 0,
                },
            ),
        )
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)

        def request(path, host="127.0.0.1", method="GET", payload=None, token=""):
            c = HTTPConnection(*server.server_address, timeout=4)
            try:
                c.request(
                    method,
                    path,
                    json.dumps(payload) if payload is not None else None,
                    headers={
                        "Host": host,
                        "Content-Type": "application/json",
                        "X-SM-Token": token,
                    },
                )
                r = c.getresponse()
                return r.status, json.load(r)
            finally:
                c.close()

        self.assertEqual(request("/api/shopping", "preview.test")[0], 403)
        status, doc = request("/api/shopping/categories")
        self.assertEqual(status, 200)
        url = "/api/shopping/purchases"
        item = {
            "id": str(uuid.uuid4()),
            "date": "2025-01-03",
            "merchant": "IKEA",
            "total": 129,
        }
        self.assertEqual(request(url, method="POST", payload=item)[0], 403)
        self.assertEqual(
            request(url, method="POST", payload=item, token=doc["token"])[0], 200
        )
        self.assertEqual(
            request("/api/shopping?year=2025")[1]["receipts"][0]["total"], 12900
        )
