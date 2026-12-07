"""Private Wren receipts and single-use quotes for one-tonne card purchases."""
from contextlib import closing, contextmanager
from datetime import date
from hashlib import sha256
from http.client import HTTPException
from pathlib import Path
import re
import sqlite3
import time
from uuid import uuid4

from .wren import CLASSIC_PORTFOLIO_ID, TOKENS_PER_TONNE, WrenHTTPError, wren_request

ORDERS = "/api/offset-orders"
QUOTE_SECONDS = 300
REMOTE_ERRORS = (ValueError, OSError, HTTPException)
ORDER = {"tons": 1, "portfolioId": CLASSIC_PORTFOLIO_ID, "paymentMethod": "stripe"}


def price(response):
    if isinstance(response, dict) and response.get("tons") == 1 and not response.get("test"):
        amount, currency = response.get("amountCharged"), response.get("currency")
        if type(amount) is int and amount > 0 and isinstance(currency, str) and re.fullmatch("[A-Za-z]{3}", currency):
            return amount, currency.upper()
    raise ValueError("Wren returned an incomplete price for one tonne.")


class WrenOffsets:
    def __init__(self, ledger_path, token_path, request=wren_request):
        self.path = Path(ledger_path).expanduser()
        self.token_path = token_path
        self.request = request
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path.touch(mode=0o600, exist_ok=True)
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS offsets (
                    id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('quoted','pending','paid','failed')),
                    day TEXT NOT NULL, created INTEGER NOT NULL, account TEXT NOT NULL,
                    amount INTEGER NOT NULL CHECK(amount > 0), currency TEXT NOT NULL,
                    receipt TEXT UNIQUE
                );
                CREATE TABLE IF NOT EXISTS offset_invoices (
                    offset_id TEXT PRIMARY KEY REFERENCES offsets(id),
                    eur_cents INTEGER NOT NULL CHECK(typeof(eur_cents)='integer' AND eur_cents > 0)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS one_pending_offset ON offsets(state) WHERE state='pending';
            """)

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.path, isolation_level="IMMEDIATE")) as conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.row_factory = sqlite3.Row
            with conn:
                yield conn

    def token(self):
        try:
            token = self.token_path.read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            token = ""
        if not token or token.startswith("wren_test_"):
            raise ValueError("Connect a personal Wren API token to buy offsets.")
        return token

    def summary(self):
        try:
            token = self.token()
        except (ValueError, OSError):
            token = None
        with self.db() as db:
            pending = db.execute("SELECT * FROM offsets WHERE state='pending'").fetchone()
        if pending and token and pending["created"] < time.time() - 60:
            self.reconcile(token, pending)
        with self.db() as db:
            rows = db.execute("""
                SELECT o.day, o.amount, o.currency, i.eur_cents AS invoiceEurCents
                FROM offsets o LEFT JOIN offset_invoices i ON i.offset_id = o.id
                WHERE o.state='paid' ORDER BY o.day DESC, o.created DESC
            """)
            history = [dict(row) for row in rows]
            pending = bool(db.execute("SELECT 1 FROM offsets WHERE state='pending'").fetchone())
        return {"history": history, "pending": pending, "connected": token is not None, "tokensPerTonne": TOKENS_PER_TONNE}

    def receipts(self):
        with self.db() as db:
            return {row[0] for row in db.execute("SELECT receipt FROM offsets WHERE state='paid' AND receipt IS NOT NULL")}

    def preview_price(self, token):
        response = self.request(token, ORDERS, {**ORDER, "dryRun": True})
        amount, currency = price(response)
        if response.get("dryRun") is not True or response.get("id") is not None:
            raise ValueError("Wren could not verify the card quote.")
        return amount, currency

    def quote(self):
        token = self.token()
        with self.db() as db:
            revision = db.execute("SELECT count(*) FROM offsets WHERE state='paid'").fetchone()[0]
        amount, currency = self.preview_price(token)
        key = uuid4().hex
        now = int(time.time())
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM offsets WHERE state='pending'").fetchone():
                raise ValueError("A previous payment is awaiting its Wren receipt.")
            if db.execute("SELECT count(*) FROM offsets WHERE state='paid'").fetchone()[0] != revision:
                raise ValueError("An offset was just recorded. Refresh to see the balance.")
            db.execute("DELETE FROM offsets WHERE state='quoted' AND created < ?", (now - QUOTE_SECONDS,))
            db.execute("INSERT INTO offsets VALUES (?, 'quoted', ?, ?, ?, ?, ?, NULL)",
                       (key, date.today().isoformat(), now, sha256(token.encode()).hexdigest(), amount, currency))
        return {"id": key, "amount": amount, "currency": currency}

    def confirm(self, key):
        token = self.token()
        with self.db() as db:
            row = db.execute("SELECT * FROM offsets WHERE id=?", (key,)).fetchone()
        if row and row["state"] in ("pending", "paid"):
            return {"state": row["state"]}
        if (not row or row["state"] != "quoted" or row["created"] < time.time() - QUOTE_SECONDS
                or row["account"] != sha256(token.encode()).hexdigest()):
            raise ValueError("This quote has expired. Get a fresh price from Wren.")
        if self.preview_price(token) != (row["amount"], row["currency"]):
            raise ValueError("Wren's price has changed. Get a fresh quote before paying.")
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            updated = db.execute("UPDATE offsets SET state='pending', created=?, day=? WHERE id=? AND state='quoted' AND created>=?",
                                 (int(time.time()), date.today().isoformat(), key, time.time() - QUOTE_SECONDS))
            if not updated.rowcount:
                current = db.execute("SELECT state FROM offsets WHERE id=?", (key,)).fetchone()
                if current and current[0] in ("paid", "pending"):
                    return {"state": current[0]}
                raise ValueError("This quote is no longer available. Refresh the balance.")
            db.execute("DELETE FROM offsets WHERE state='quoted'")
        # Commit before contacting Stripe via Wren. A lost response must never trigger another charge.
        try:
            response = self.request(token, ORDERS, {**ORDER, "note": "S.T. token activity " + key, "dryRun": False})
            amount, currency = price(response)
            receipt = response.get("id")
            if response.get("dryRun") or not isinstance(receipt, str) or not receipt:
                raise ValueError("Missing card receipt.")
        except WrenHTTPError as error:
            if error.status in (400, 401, 402, 403, 422):
                with self.db() as db:
                    db.execute("UPDATE offsets SET state='failed' WHERE id=? AND state='pending'", (key,))
                raise ValueError(f"Wren declined the order (HTTP {error.status}). Check your Wren payment settings.") from error
            return {"state": "pending"}
        except REMOTE_ERRORS:
            return {"state": "pending"}
        self.record(key, amount, currency, receipt)
        return {"state": "paid"}

    def record(self, key, amount, currency, receipt):
        with self.db() as db:
            db.execute("UPDATE offsets SET state='paid', amount=?, currency=?, receipt=? WHERE id=? AND state='pending'",
                       (amount, currency, receipt, key))

    def reconcile(self, token, row):
        # Only recover a standalone card purchase carrying our unique note. Wren's history reports USD cents.
        try:
            orders = self.request(token, ORDERS)
            ids = {order.get("stripe_charge_id") for field in ("offsetOrders", "uncertifiedOffsetOrders")
                   for order in orders[field] if order.get("note") == "S.T. token activity " + row["id"]}
            ids.discard(None)
            if len(ids) != 1:
                return
            receipts = self.request(token, "/api/purchases")["purchases"]
            for receipt in receipts:
                amount = receipt.get("totalAmountPaidByCustomer")
                if receipt.get("stripeChargeId") in ids and type(amount) is int and amount > 0:
                    self.record(row["id"], amount, "USD", receipt["stripeChargeId"])
                    return
        except (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError):
            return
