import calendar
import datetime as dt
import fcntl
import json
import logging
import threading
from collections import Counter

from .ledger import PRAGUE, image_path, rohlik_receipt, today
from .rohlik import ImportFailure, Rohlik


def month_orders(client, first, last, expected):
    receipts = {}

    def fetch(start, end):
        # Fetch through the following midnight. Summary ranges include their final day.
        until = end + dt.timedelta(days=1)
        data = client.call(
            "fetch_orders",
            order_type="delivered",
            date_from=start.isoformat(),
            date_to=until.isoformat(),
        )
        orders = data.get("orders") or []
        if not isinstance(orders, list):
            raise ImportFailure("Rohlík returned an invalid order list.")
        if len(orders) >= 15 and start < end:
            middle = start + (end - start) // 2
            fetch(start, middle)
            fetch(middle + dt.timedelta(days=1), end)
            return
        for order in orders:
            if not order.get("items") and order.get("itemsCount"):
                detail = (
                    client.call("fetch_orders", order_id=int(order["id"])).get("orders")
                    or []
                )
                if not detail:
                    raise ImportFailure("Rohlík could not return a receipt's items.")
                order = detail[0]
            receipt = rohlik_receipt(order)
            # Rohlík buckets its summaries at UTC midnight. The dashboard displays Czech civil dates.
            timestamp = dt.datetime.fromisoformat(order["orderTime"])
            source_date = (
                (timestamp if timestamp.tzinfo else timestamp.replace(tzinfo=PRAGUE))
                .astimezone(dt.UTC)
                .date()
            )
            if start <= source_date <= end:
                receipts[receipt["id"]] = receipt

    fetch(first, last)
    if len(receipts) != expected:
        raise ImportFailure(
            f"{first:%Y-%m} returned {len(receipts)} delivered receipts for {expected} orders. Retry to recheck coverage."
        )
    return receipts.values()


def fill_photos(client, ledger, update):
    counts, names = Counter(), {}
    with ledger.connect() as db:
        cutoff = (today() - dt.timedelta(days=60)).isoformat()
        known = {
            row[0]
            for row in db.execute(
                "SELECT key FROM photos WHERE url IS NOT NULL OR checked>=?", (cutoff,)
            )
        }
        for (body,) in db.execute("SELECT body FROM receipts WHERE id LIKE 'rohlik:%'"):
            for item in json.loads(body)["lines"]:
                key = item["key"]
                if key not in known and not item.get("image"):
                    counts[key] += 1
                    names[key] = item["name"]
    # Commit each batch so an interrupted catalog pass resumes with the remaining products.
    keys = [k for k, _ in counts.most_common()]
    for offset in range(0, len(keys), 4):
        update(f"Finding product photos · {offset} / {len(keys)}")
        batch = keys[offset : offset + 4]
        result = client.call(
            "batch_search_products",
            queries=[
                {"keyword": names[k], "include_fields": ["imgPath"]} for k in batch
            ],
        )
        by_query = {
            r.get("query", {}).get("keyword"): r
            for r in result.get("results", [])
            if r.get("success", True)
        }
        with ledger.connect() as db:
            for k in batch:
                if names[k] not in by_query:
                    continue
                match = next(
                    (
                        p
                        for p in by_query[names[k]].get("products", [])
                        if str(p.get("productId")) == k.partition(":")[2]
                    ),
                    {},
                )
                db.execute(
                    "INSERT OR REPLACE INTO photos VALUES (?,?,?)",
                    (k, image_path(match.get("imgPath")), today().isoformat()),
                )


def synchronize(client, ledger, update):
    now = today()
    lifetime = client.call(
        "analyze_spending",
        date_from="2000-01-01",
        date_to=now.isoformat(),
        include_monthly_breakdown=False,
    )
    if "order_count" not in lifetime and not lifetime.get("is_empty"):
        raise ImportFailure("Rohlík did not return its order count.")
    target = int(lifetime.get("order_count", 0))
    total, end = 0, now
    seen_months = set()
    while total < target and end.year >= 2000:
        start = dt.date(max(2000, end.year - 1), 1, 1)
        report = client.call(
            "analyze_spending",
            date_from=start.isoformat(),
            date_to=end.isoformat(),
            include_monthly_breakdown=True,
        )
        for month in sorted(
            report.get("monthly_breakdown") or [],
            key=lambda r: r["month"],
            reverse=True,
        ):
            count, key = int(month["order_count"]), month["month"]
            if not count:
                continue
            seen_months.add(key)
            signature = json.dumps(["utc-v2", count, month.get("spend")])
            first = dt.date.fromisoformat(key + "-01")
            last = min(
                now, first.replace(day=calendar.monthrange(first.year, first.month)[1])
            )
            with ledger.connect() as db:
                saved = db.execute(
                    "SELECT signature FROM imports WHERE month=?", (key,)
                ).fetchone()
            if saved != (signature,) or first >= (now - dt.timedelta(days=31)).replace(
                day=1
            ):
                update(f"Importing {key} · {total} / {target} orders checked")
                receipts = month_orders(client, first, last, count)
                with ledger.connect() as db:
                    db.executemany(
                        "INSERT OR REPLACE INTO receipts VALUES (?,?,?)",
                        [(r["id"], r["date"], json.dumps(r)) for r in receipts],
                    )
                    old = {
                        r[0]
                        for r in db.execute(
                            "SELECT id FROM import_orders WHERE month=?", (key,)
                        )
                    }
                    ids = {r["id"] for r in receipts}
                    db.executemany(
                        "DELETE FROM receipts WHERE id=?", [(i,) for i in old - ids]
                    )
                    db.execute("DELETE FROM import_orders WHERE month=?", (key,))
                    db.executemany(
                        "INSERT OR REPLACE INTO import_orders VALUES (?,?)",
                        [(key, i) for i in ids],
                    )
                    db.execute(
                        "INSERT OR REPLACE INTO imports VALUES (?,?)", (key, signature)
                    )
            total += count
        end = start - dt.timedelta(days=1)
    if total != target:
        raise ImportFailure(
            f"Verified {total} of {target} orders. Retry to recheck coverage."
        )
    with ledger.connect() as db:
        for (old_month,) in db.execute("SELECT month FROM imports").fetchall():
            if old_month not in seen_months:
                db.execute("DELETE FROM import_orders WHERE month=?", (old_month,))
                db.execute("DELETE FROM imports WHERE month=?", (old_month,))
        verified = db.execute("SELECT COUNT(*) FROM import_orders").fetchone()[0]
        if verified != target:
            raise ImportFailure(
                f"Verified {verified} unique receipts for {target} orders. Retry to recheck coverage."
            )
        db.execute(
            "DELETE FROM receipts WHERE id LIKE 'rohlik:%' AND id NOT IN (SELECT id FROM import_orders)"
        )
        db.execute(
            "INSERT OR REPLACE INTO settings VALUES ('lastSync',?)",
            (json.dumps(dt.datetime.now(PRAGUE).isoformat()),),
        )
    fill_photos(client, ledger, update)


class Sync:
    def __init__(self, ledger, binary=None):
        self.ledger, self.binary = ledger, binary
        self.lock = threading.Lock()
        self.status = {"running": False, "message": ""}

    def start(self):
        with self.lock:
            if not self.status["running"]:
                self.status = {"running": True, "message": "Connecting to Rohlík…"}
                threading.Thread(target=self.run, daemon=True).start()
            return self.status

    def run(self):
        def progress(message):
            self.status = {"running": True, "message": message}

        try:
            self.ledger.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with (self.ledger.path.parent / "shopping-sync.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with Rohlik(self.binary) as client:
                    synchronize(client, self.ledger, progress)
            message = "Rohlík history is up to date."
        except BlockingIOError:
            message = "Another console process is importing Rohlík purchases."
        except ImportFailure as exc:
            message = str(exc)
        except Exception as exc:  # noqa: BLE001 — release the worker and keep private receipt data out of logs.
            logging.getLogger(__name__).warning(
                "Shopping sync failed (%s)", type(exc).__name__
            )
            message = "The import stopped on an unexpected response. Verified months have been saved."
        self.status = {"running": False, "message": message}
