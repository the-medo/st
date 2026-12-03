"""Public object definitions and daily object changes in a droid property manifest."""

import re


def require(condition, message):
    if not condition:
        raise ValueError(message)


def words(value):
    return isinstance(value, str) and 0 < len(value.strip()) <= 160


def slug(value):
    return (
        isinstance(value, str)
        and re.fullmatch(r"[a-z][a-z0-9-]{0,62}", value) is not None
        and value not in {"constructor", "prototype"}
    )


def room_id(record, rooms, label):
    room = record.get("room") if isinstance(record, dict) else None
    require(isinstance(room, str) and room in rooms, f"Unknown room for {label}")
    return room


def object_catalog(manifest):
    """Return state/placement choices. Models and pose coordinates stay in the property."""
    rooms = {r["id"] for r in manifest["rooms"]}
    catalog = {}
    for kind, field in (("fixture", "fixtures"), ("possession", "possessions")):
        records = manifest.get(field, [])
        require(isinstance(records, list), f"{field} must be a list")
        for record in records:
            require(isinstance(record, dict), f"Each {kind} must be an object")
            key = record.get("id")
            require(slug(key) and key not in catalog, f"Invalid or duplicate object id: {key}")
            require(words(record.get("name")), f"Name the {kind}: {key}")
            states = record.get("states", [])
            require(
                isinstance(states, list) and all(slug(v) for v in states)
                and len(set(states)) == len(states),
                f"Invalid or duplicate state for {key}",
            )
            if "initial" in record:
                require(record["initial"] in states, f"Unknown initial state for {key}")
            placements = []
            if kind == "fixture":
                room = room_id(record, rooms, key)
                require("placements" not in record, f"A fixture has a fixed room: {key}")
            else:
                room = room_id(record.get("home"), rooms, f"{key}.home")
                placements.append({"id": "home", "room": room})
                alternatives = record.get("placements", {})
                require(isinstance(alternatives, dict), f"Named placements must be an object: {key}")
                for place, pose in alternatives.items():
                    require(slug(place) and place != "home", f"Invalid or reserved placement: {key}.{place}")
                    placements.append({"id": place, "room": room_id(pose, rooms, f"{key}.{place}")})
            catalog[key] = {
                "id": key, "name": record["name"], "kind": kind, "room": room,
                "states": states, "placements": placements,
            }
            if states:
                catalog[key]["initial"] = record.get("initial", states[0])
    return catalog


def validate_house_events(events, catalog):
    require(isinstance(events, list), "houseEvents must be a list")
    seen = set()
    for event in events:
        require(isinstance(event, dict), "Each house event must be an object")
        key = event.get("id")
        require(slug(key) and key not in seen, f"Invalid or duplicate house event id: {key}")
        seen.add(key)
        at = event.get("at")
        require(
            isinstance(at, str) and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", at),
            f"Expected a local 24-hour HH:MM for event {key}",
        )
        obj = event.get("object")
        require(isinstance(obj, str) and obj in catalog, f"Unknown object for event {key}")
        require("state" in event or "placement" in event, f"Set a state or placement in event {key}")
        definition = catalog[obj]
        if "state" in event:
            require(event["state"] in definition["states"], f"Unknown state for {obj} in event {key}")
        if "placement" in event:
            placements = [p["id"] for p in definition["placements"]]
            require(event["placement"] in placements, f"Unknown placement for {obj} in event {key}")
