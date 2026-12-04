"""Private shopping receipts. Store only facts used by the dashboard."""

import contextlib
import datetime as dt
import json
import math
import re
import sqlite3
import unicodedata
import uuid
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

PRAGUE = ZoneInfo("Europe/Prague")


def today():
    return dt.datetime.now(PRAGUE).date()


def fold(value):
    return "".join(
        c
        for c in unicodedata.normalize("NFKD", value.casefold())
        if not unicodedata.combining(c)
    )


# Match receipt names in Czech or English. Owner rules take precedence.
GROUPS = {
    "Dairy": [
        "mléko",
        "mléčný",
        "jogurt",
        "sýr",
        "máslo",
        "smetana",
        "tvaroh",
        "kefír",
        "milk",
        "cheese",
    ],
    "Bakery": ["chléb", "pečivo", "houska", "rohlíky", "bageta", "croissant", "bread"],
    "Produce": [
        "rajčat",
        "banán",
        "jablk",
        "brambor",
        "okurk",
        "paprika",
        "mrkev",
        "salát",
        "brokolic",
        "cibul",
        "avokád",
        "citron",
        "pomeranč",
        "hrušk",
        "jahod",
        "borůvk",
    ],
    "Meat & fish": ["kuřecí", "vepřov", "hovězí", "krůtí", "losos", "šunka", "treska"],
    "Pantry": [
        "rýže",
        "rýži",
        "mouka",
        "těstoviny",
        "vejce",
        "olej",
        "luštěniny",
        "konzerva",
        "nudle",
        "čočka",
    ],
    "Coffee & tea": ["káva", "kávové", "kávová", "espresso", "čaj", "coffee"],
    "Breakfast": ["vločky", "müsli", "granola", "cereál", "kaše"],
    "Snacks & sweets": [
        "čokolád",
        "sušenk",
        "oplatk",
        "chips",
        "brambůr",
        "bonbon",
        "tyčink",
        "oříšk",
        "mandle",
    ],
    "Deli": ["pomazánk", "hummus", "salám", "klobás", "paštik"],
    "Frozen": ["mražen", "zmrzlin", "nanuk"],
    "Drinks": ["nápoj", "pivo", "víno", "minerální voda", "džus", "limonáda", "cola"],
    "Household": ["prací", "toaletní papír", "ubrousky", "čisticí", "mytí nádobí"],
    "Collectibles": ["star wars"],
    "Furniture": ["kallax", "billy knihov"],
    "Storage": ["kuggis"],
}
DEFAULT_RULES = {
    "categories": [{"id": fold(k).split()[0], "name": k} for k in GROUPS]
    + [{"id": "other", "name": "Uncategorized"}],
    "rules": [
        {"contains": term, "categoryId": fold(k).split()[0]}
        for k, terms in GROUPS.items()
        for term in terms
    ],
}


def string(value, limit=160):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError("A required text field is missing or too long.")
    return value.strip()


def number(value, *, positive=False):
    if isinstance(value, bool):
        raise TypeError("Expected a numeric amount.")
    try:
        v = float(value)
    except (ValueError, TypeError, OverflowError):
        raise ValueError("Expected a numeric amount.") from None
    if not math.isfinite(v) or abs(v) > 1e10 or (positive and v <= 0):
        raise ValueError("Amount is out of range.")
    return v


def cents(value):
    return round(Decimal(str(number(value))) * 100)


def checked_rules(doc):
    if not isinstance(doc, dict):
        raise TypeError("Expected category definitions.")
    cats, rules = doc.get("categories"), doc.get("rules")
    if (
        not isinstance(cats, list)
        or not 1 <= len(cats) <= 500
        or not isinstance(rules, list)
        or len(rules) > 3000
    ):
        raise ValueError("Expected a list of categories and matching rules.")
    if not all(isinstance(c, dict) for c in cats + rules):
        raise ValueError("Invalid category or rule.")
    cats = [
        {"id": string(c.get("id"), 80), "name": string(c.get("name"), 80)} for c in cats
    ]
    ids = {c["id"] for c in cats}
    if (
        "other" not in ids
        or len(ids) != len(cats)
        or len({fold(c["name"]) for c in cats}) != len(cats)
        or any(not re.fullmatch(r"[a-z0-9-]+", k) for k in ids)
    ):
        raise ValueError(
            "Use unique category IDs and names and retain the fallback category 'other'."
        )
    rules = [
        {
            "contains": string(r.get("contains"), 160),
            "categoryId": string(r.get("categoryId"), 80),
        }
        for r in rules
    ]
    if any(r["categoryId"] not in ids for r in rules) or len(
        {fold(r["contains"]) for r in rules}
    ) != len(rules):
        raise ValueError(
            "Each rule needs unique matching text and an existing category."
        )
    return {"categories": cats, "rules": rules}


def image_path(value):
    if not isinstance(value, str):
        return None
    path = urlsplit(value)
    if (path.scheme or path.netloc) and (
        path.scheme != "https" or path.netloc != "cdn.rohlik.cz"
    ):
        return None
    if (
        re.fullmatch(r"/images/grocery/products/[\w./-]+", path.path)
        and ".." not in path.path
    ):
        return "https://cdn.rohlik.cz" + path.path
    return None


def rohlik_receipt(order):
    oid = int(order["id"])
    if oid <= 0 or order.get("state") not in {"DELIVERED", None}:
        raise ValueError("Expected a delivered Rohlík order.")
    when = dt.datetime.fromisoformat(order["orderTime"])
    date = (when.astimezone(PRAGUE) if when.tzinfo else when).date().isoformat()
    warranty = order.get("warrantyInfo") or {}
    details = {
        i.get("productId", i.get("inventoryId")): i
        for group in ("enabledData", "disabledData")
        for i in warranty.get(group) or []
    }
    lines = []
    adjustments = 0
    for item in order.get("items") or []:
        if item.get("currency") not in (None, "CZK"):
            raise ValueError("Expected CZK on the Rohlík receipt.")
        packs = number(item["quantity"])
        if packs <= 0:
            # Unfulfilled lines have no purchased units. Keep any monetary correction on the receipt.
            adjustments += cents(item["totalPrice"])
            continue
        pid = int(item["id"])
        detail = details.get(pid, {})
        qty, unit = packs, "pack"
        pack = item.get("textualAmount") or ""
        if (
            detail.get("weighted")
            and detail.get("totalWeight")
            and item.get("unit") == "kg"
        ):
            qty, unit = number(detail["totalWeight"], positive=True), "kg"
        else:
            match = re.fullmatch(
                r"\s*(\d+(?:[,.]\d+)?)\s*(kg|g|l|ml|ks|pcs?)\s*", pack, re.IGNORECASE
            )
            if match and float(match[1].replace(",", ".")) > 0:
                u = match[2].lower()
                qty = (
                    packs
                    * float(match[1].replace(",", "."))
                    / (1000 if u in {"ml", "g"} else 1)
                )
                unit = "kg" if u in {"kg", "g"} else "L" if u in {"l", "ml"} else "pc"
        lines.append(
            {
                "key": f"rohlik:{pid}",
                "name": string(item["name"], 500),
                "qty": round(qty, 6),
                "unit": unit,
                "packs": packs,
                "package": pack,
                "amount": cents(item["totalPrice"]),
                "image": image_path(detail.get("image") or item.get("image")),
            }
        )
    if not order.get("items") and order.get("itemsCount", 0):
        raise ValueError("Rohlík returned a receipt without its purchased items.")
    price = order.get("priceComposition") or {}
    charges = {
        k: cents(v["amount"])
        for k, v in price.items()
        if isinstance(v, dict) and v.get("amount") is not None
    }
    if adjustments:
        charges["adjustments"] = adjustments
    return {
        "id": f"rohlik:{oid}",
        "date": date,
        "merchant": "Rohlík",
        "total": cents(order["totalPrice"]),
        "lines": lines,
        "charges": charges,
    }


def manual_receipt(payload):
    uid = str(uuid.UUID(string(payload.get("id"), 36)))
    merchant = string(payload.get("merchant"), 120)
    date = dt.date.fromisoformat(string(payload.get("date"), 10))
    if date > today():
        raise ValueError("Choose a purchase date up to today.")
    items = payload.get("lines", [])
    if not isinstance(items, list) or len(items) > 300:
        raise ValueError("Expected up to 300 purchase lines.")
    rows = []
    for i in items:
        if not isinstance(i, dict):
            raise TypeError("Expected a purchase line.")
        name, unit = string(i.get("name"), 240), string(i.get("unit"), 24)
        qty, price = number(i.get("qty"), positive=True), number(i.get("price"))
        if price < 0:
            raise ValueError("Unit price must be zero or positive.")
        key = json.dumps([fold(merchant), fold(name)], ensure_ascii=False)
        rows.append(
            {
                "key": "manual:" + key,
                "name": name,
                "qty": qty,
                "unit": unit,
                "amount": cents(Decimal(str(qty)) * Decimal(str(price))),
                "categoryId": i.get("categoryId") or "other",
            }
        )
    total = sum(i["amount"] for i in rows) if rows else cents(payload.get("total"))
    if total < 0:
        raise ValueError("The purchase total must be zero or positive.")
    return {
        "id": "manual:" + uid,
        "merchant": merchant,
        "date": date.isoformat(),
        "total": total,
        "lines": rows,
        "charges": {},
    }


class Conflict(ValueError):
    pass


class Ledger:
    def __init__(self, directory):
        self.path = Path(directory) / "shopping.sqlite"

    @contextlib.contextmanager
    def connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with contextlib.closing(sqlite3.connect(self.path, timeout=15)) as db:
            self.path.chmod(0o600)
            db.executescript("""
                CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,date TEXT NOT NULL,body TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS receipt_date ON receipts(date);
                CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS photos(key TEXT PRIMARY KEY, url TEXT, checked TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS import_orders(month TEXT NOT NULL, id TEXT PRIMARY KEY);
                CREATE INDEX IF NOT EXISTS import_month ON import_orders(month);
                CREATE TABLE IF NOT EXISTS imports(month TEXT PRIMARY KEY, signature TEXT NOT NULL);
            """)
            with db:
                yield db

    @staticmethod
    def settings(db, key, fallback):
        row = db.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return json.loads(row[0]) if row else fallback

    def snapshot(self, year=None):
        with self.connect() as db:
            db.execute("BEGIN")
            years = [
                r[0]
                for r in db.execute(
                    "SELECT DISTINCT substr(date,1,4) FROM receipts ORDER BY 1 DESC"
                )
            ]
            year = year or (years[0] if years else str(today().year))
            if year != "all" and not re.fullmatch(r"[0-9]{4}", year):
                raise ValueError("Invalid year.")
            rows = [
                json.loads(r[0])
                for r in db.execute(
                    "SELECT body FROM receipts WHERE date BETWEEN ? AND ? ORDER BY date DESC,id DESC",
                    ("0001-01-01", "9999-12-31")
                    if year == "all"
                    else (year + "-01-01", year + "-12-31"),
                )
            ]
            photos = dict(
                db.execute("SELECT key,url FROM photos WHERE url IS NOT NULL")
            )
            for receipt in rows:
                for line in receipt["lines"]:
                    if not line.get("image") and line["key"] in photos:
                        line["image"] = photos[line["key"]]
            return {
                "year": year,
                "years": sorted(set(years + [str(today().year)]), reverse=True),
                "today": today().isoformat(),
                "receipts": rows,
                **self.settings(db, "categories", {"version": 0, **DEFAULT_RULES}),
                "lastSync": self.settings(db, "lastSync", None),
            }

    def categories(self):
        with self.connect() as db:
            return self.settings(db, "categories", {"version": 0, **DEFAULT_RULES})

    def category_action(self, payload):
        doc = self.categories()
        revision = payload.get("version")
        if type(revision) is not int:
            raise ValueError("Supply the category version.")
        action = payload.get("action")
        category_id = string(payload.get("categoryId"), 80)
        value = string(payload.get("text"), 160)
        cat = next((c for c in doc["categories"] if c["id"] == category_id), None)
        categories = [dict(c) for c in doc["categories"]]
        rules = list(doc["rules"])
        if action == "create":
            if cat and cat["name"] != value:
                raise Conflict("Category ID already exists.")
            if not cat:
                categories.append({"id": category_id, "name": value})
        elif not cat:
            raise ValueError("Unknown category.")
        elif action == "rename":
            for c in categories:
                if c["id"] == category_id:
                    c["name"] = value
        elif action in {"match", "remove_match"}:
            rules = [
                r
                for r in rules
                if not (
                    fold(r["contains"]) == fold(value)
                    and (action == "match" or r["categoryId"] == category_id)
                )
            ]
            if action == "match":
                rules.insert(0, {"categoryId": category_id, "contains": value})
        else:
            raise ValueError("Unknown category action.")
        result = self.replace_rules(
            {"version": revision, "categories": categories, "rules": rules}
        )
        return {
            "version": result["version"],
            "categoryId": category_id,
            "action": action,
            "text": value,
        }

    def replace_rules(self, payload):
        validated = checked_rules(payload)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            current = self.settings(db, "categories", {"version": 0, **DEFAULT_RULES})
            version = current["version"]
            if payload.get("version") in (version, version - 1) and all(
                current[k] == validated[k] for k in validated
            ):
                return current
            if type(payload.get("version")) is not int or payload["version"] != version:
                raise Conflict("Categories changed. Reload before saving.")
            result = {"version": version + 1, **validated}
            db.execute(
                "INSERT OR REPLACE INTO settings VALUES ('categories',?)",
                (json.dumps(result),),
            )
        return result

    def add(self, payload):
        receipt = manual_receipt(payload)
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            ids = {
                c["id"]
                for c in self.settings(db, "categories", DEFAULT_RULES)["categories"]
            }
            if any(row["categoryId"] not in ids for row in receipt["lines"]):
                raise ValueError("A selected category no longer exists.")
            body = json.dumps(receipt)
            existing = db.execute(
                "SELECT body FROM receipts WHERE id=?", (receipt["id"],)
            ).fetchone()
            if existing and existing[0] != body:
                raise Conflict("This purchase ID is already in use.")
            db.execute(
                "INSERT OR IGNORE INTO receipts VALUES (?,?,?)",
                (receipt["id"], receipt["date"], body),
            )
        return {"id": receipt["id"], "date": receipt["date"]}
