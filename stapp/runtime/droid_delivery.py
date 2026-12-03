"""Virtual catalogue orders run on a shared wall clock, including while the faceplate sleeps."""
import time
from uuid import UUID

from droid_manifest import require

ARRIVAL = 60
UNLOAD = 71
CLEAR = 140


def projection(state, now):
    orders = state.get("orders", {}).values()
    return [order for order in orders if order["clearAt"] > now], next(
        (order for order in reversed(list(orders)) if order["clearAt"] <= now), None
    )


def order(prop, req):
    with prop.locked() as state:
        manifest, _ = prop.definitions(state["revision"])
        items = manifest.get("deliveryItems", {})
        if req["op"] == "catalogue":
            return {"items": items, "orders": list(state.get("orders", {}).values())[-20:]}
        key = str(UUID(req["id"]))
        item = req["item"].strip().casefold()
        for sku, name in items.items():
            if item in (sku.casefold(), name.casefold()):
                item = sku
                break
        if item == "kettle" and "enamel-kettle" in items:
            item = "enamel-kettle"
        orders = state.setdefault("orders", {})
        existing = orders.get(key)
        if existing:
            require(existing["item"] == item, "This order ID already belongs to another item")
            return existing
        require(item in items, "Unknown virtual item. Read the droid catalogue for available items.")
        require(any(r["id"] == "front-yard" for r in manifest["rooms"]), "The virtual delivery bay is unavailable")
        now = time.time()
        pending, _ = projection(state, now)
        require(len(pending) < 12, "The delivery queue is full")
        start = max([now, *(o["clearAt"] for o in pending)])
        receipt = {"id": key, "item": item, "name": items[item], "startedAt": start,
                   "arrivesAt": start + ARRIVAL, "unloadedAt": start + UNLOAD, "clearAt": start + CLEAR}
        orders[key] = receipt
        prop.commit(state)
        return receipt
