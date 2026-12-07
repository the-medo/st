"""Read-only summary of everything the connected Wren account has offset, for the Wren page."""
from collections import defaultdict
from hashlib import sha256
from http.client import HTTPException
import json
import logging
import math
import os
from pathlib import Path
import sqlite3
from threading import Event, Lock
import time

from .wren import CLASSIC_PORTFOLIO_ID, wren_request

# The reading is kept for a day. The background job checks hourly, so a host that slept
# past the day mark catches up soon after it wakes.
DAY_SECONDS = 24 * 3600
CHECK_SECONDS = 3600
REFRESH_SECONDS = 60
KM_PER_MILE = 1.609344
WREN = "https://www.wren.co"
# Wren's API has no page slugs. These come from the Classic portfolio page and
# several slugs differ from the project names, so unknown projects get no link.
PROJECT_PAGES = {
    10: "tech-enabled-rainforest-protection", 13: "enhanced-mineral-weathering", 18: "biochar-carbon-removal",
    25: "adipic-acid", 39: "refrigerant-destruction", 40: "clean-cookstoves-in-east-africa", 41: "carbon-removal-alliance",
    43: "biochar-carbon-removal", 46: "landfill-methane-abatement", 47: "improved-forest-management-in-maine",
    49: "carbon-gap", 51: "reducing-methane-from-rice-fields", 52: "opportunity-green", 53: "adipic-acid",
}
SOURCES = {"subscription": "subscription", "flight": "flight", "custom-duration": "custom"}


class WrenUnavailable(Exception):
    pass


def tons(value):
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else 0


def kind(order, token_receipts):
    """Group an allocation by why it was bought. Token purchases are the ones S.T.'s ledger holds a receipt for."""
    source = SOURCES.get(order.get("source"))
    if source:
        return source
    return "tokens" if order.get("stripe_charge_id") in token_receipts else "other"


def certificate(url):
    return url if isinstance(url, str) and url.startswith(WREN + "/") and not any(c in url for c in "\"'<> ") else None


def summarize(orders, purchases, portfolios, token_receipts):
    certified = [o for o in orders.get("offsetOrders") or [] if isinstance(o, dict)]
    uncertified = [o for o in orders.get("uncertifiedOffsetOrders") or [] if isinstance(o, dict)]
    years = defaultdict(lambda: defaultdict(float))
    months = defaultdict(lambda: defaultdict(float))
    by_charge = defaultdict(lambda: defaultdict(float))
    by_project = defaultdict(float)
    for order in certified:
        amount, group = tons(order.get("tons")), kind(order, token_receipts)
        created = order.get("created_at")
        if isinstance(created, str) and len(created) >= 10:
            years[created[:4]][group] += amount
            months[created[:7]][group] += amount
        by_charge[order.get("stripe_charge_id")][group] += amount
        by_project[order.get("project_id")] += amount
    for order in uncertified:
        by_charge[order.get("stripe_charge_id")][kind(order, token_receipts)] += tons(order.get("tons"))

    portfolio = next((p for p in portfolios.get("portfolios") or [] if isinstance(p, dict) and p.get("id") == CLASSIC_PORTFOLIO_ID), {})
    names = {p.get("id"): p["name"].strip() for p in portfolio.get("projects") or []
             if isinstance(p, dict) and type(p.get("id")) is int and isinstance(p.get("name"), str) and p["name"].strip()}
    projects, earlier = {}, 0.0
    for project_id, amount in by_project.items():
        if project_id not in names:
            earlier += amount
            continue
        slug = PROJECT_PAGES.get(project_id)
        key = slug or names[project_id]
        entry = projects.setdefault(key, {"name": names[project_id], "tons": 0.0, "url": f"{WREN}/projects/{slug}" if slug else None})
        entry["tons"] += amount

    receipts = []
    for purchase in purchases.get("purchases") or []:
        if not isinstance(purchase, dict) or not isinstance(purchase.get("createdAt"), str):
            continue
        groups = by_charge.get(purchase.get("stripeChargeId"), {})
        paid = purchase.get("totalAmountPaidByCustomer")
        receipts.append({
            "day": purchase["createdAt"][:10],
            "tons": tons(purchase.get("totalTons")),
            "usdCents": paid if type(paid) is int and paid >= 0 else None,
            "kinds": sorted(groups, key=lambda group: -groups[group]) or ["other"],
            "certificate": certificate(purchase.get("certificateUrl")),
        })
    receipts.sort(key=lambda r: r["day"], reverse=True)

    stats = orders.get("stats") if isinstance(orders.get("stats"), dict) else {}
    return {
        "connected": True,
        "since": receipts[-1]["day"] if receipts else None,
        "tons": tons(stats.get("totalTons")) or sum(by_project.values()),
        "inProgressTons": sum(tons(o.get("tons")) for o in uncertified),
        "equivalents": {
            "treesPerYear": tons(stats.get("approximateTreesSavedPerYearEquivalent")),
            "kmDriven": tons(stats.get("approximateMilesDrivenEquivalent")) * KM_PER_MILE,
            "flights": tons(stats.get("approximateFlightsTakenEquivalent")),
        },
        "paidUsdCents": sum(r["usdCents"] or 0 for r in receipts),
        "years": [{"year": year, "tons": dict(groups)} for year, groups in sorted(years.items())],
        "months": [{"month": month, "tons": dict(groups)} for month, groups in sorted(months.items())],
        "purchases": receipts,
        "projects": sorted(projects.values(), key=lambda p: -p["tons"]),
        "earlierProjectsTons": earlier,
    }


class WrenHistory:
    def __init__(self, offsets, path=None, request=wren_request, clock=time.time):
        self.offsets = offsets
        self.path = Path(path) if path else None
        self.request = request
        self.clock = clock
        self.lock = Lock()
        self.stop = Event()
        self.cache = self.load()  # (key, fetched_at, summary)

    def load(self):
        if not self.path:
            return None
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            key, fetched, summary = saved["key"], saved["fetched"], saved["summary"]
        except FileNotFoundError:
            return None
        except (OSError, ValueError, KeyError, TypeError):
            logging.warning("Ignoring an unreadable saved Wren history")
            return None
        if isinstance(key, str) and type(fetched) in (int, float) and isinstance(summary, dict) and summary.get("connected") is True:
            return key, float(fetched), summary
        return None

    def save(self):
        if not self.path:
            return
        key, fetched, summary = self.cache
        temp = self.path.with_name(self.path.name + ".tmp")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w", encoding="utf-8") as file:
                json.dump({"key": key, "fetched": fetched, "summary": summary}, file)
            os.replace(temp, self.path)
        except OSError:
            logging.exception("Could not save the Wren history")

    def get(self, refresh=False):
        try:
            token = self.offsets.token()
        except (ValueError, OSError):
            return {"connected": False}
        # A new receipt in S.T.'s ledger changes how purchases are grouped, so it starts a fresh read.
        receipts = frozenset(self.offsets.receipts())
        key = sha256("\n".join([token, *sorted(receipts)]).encode()).hexdigest()
        with self.lock:
            now = self.clock()
            if self.cache and self.cache[0] == key:
                age = now - self.cache[1]
                if age < (REFRESH_SECONDS if refresh else DAY_SECONDS):
                    return {**self.cache[2], "updated": self.cache[1]}
            try:
                summary = summarize(self.request(token, "/api/offset-orders"), self.request(token, "/api/purchases"),
                                    self.request(token, "/api/portfolios"), receipts)
            except (ValueError, OSError, HTTPException, AttributeError, KeyError, TypeError) as error:
                logging.warning("Could not read the Wren history: %s", type(error).__name__)
                if self.cache and self.cache[0] == key:
                    return {**self.cache[2], "updated": self.cache[1], "stale": True}
                raise WrenUnavailable("Could not read your Wren history. Try again in a few minutes.") from error
            self.cache = (key, now, summary)
            self.save()
            return {**summary, "updated": now}

    def run(self):
        """Refresh the saved reading once it is a day old; a failed read is retried at the next check."""
        while not self.stop.is_set():
            try:
                self.get()
            except (WrenUnavailable, sqlite3.Error):
                pass
            self.stop.wait(CHECK_SECONDS)
