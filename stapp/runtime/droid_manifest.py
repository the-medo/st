"""Validate the on-disk contract shared by the property editor and Three.js."""

import json
import math
import re
from collections import Counter
from pathlib import Path

CORE = {"greenhouse", "patio", "reading", "kitchen", "workroom", "charging"}
ACTIONS = {
    "working",
    "reading",
    "sitting",
    "drinking",
    "chilling",
    "planting",
    "harvesting",
    "charging",
    "using",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def words(value):
    return isinstance(value, str) and 0 < len(value.strip()) <= 160


def color(value):
    return isinstance(value, str) and re.fullmatch(r"#[a-fA-F0-9]{6}", value)


def triple(value):
    return isinstance(value, list) and len(value) == 3 and all(number(v) for v in value)


def load_manifest(source):
    data = json.loads((Path(source) / "property.json").read_text())
    require(
        isinstance(data, dict) and data.get("version") == 1,
        "Expected property.json version 1",
    )
    rooms = data.get("rooms")
    require(isinstance(rooms, list) and rooms, "Property must contain rooms")
    places = {}
    for r in rooms:
        require(isinstance(r, dict), "Each room must be an object")
        key = r.get("id")
        require(
            isinstance(key, str)
            and re.fullmatch(r"[a-z][a-z0-9-]{0,62}", key)
            and key not in {"follow", "__proto__", "constructor", "prototype"},
            "Invalid room id",
        )
        require(
            key not in places and words(r.get("name")),
            f"Duplicate id or missing name: {key}",
        )
        require(
            all(type(r.get(k)) is int for k in ("col", "row")),
            f"Invalid grid coordinates: {key}",
        )
        require(
            all(color(r.get(k)) for k in ("ink", "paper", "wall", "floor")),
            f"Invalid room color: {key}",
        )
        require(type(r.get("openAir", False)) is bool, f"Invalid openAir: {key}")
        kind = r.get("kind")
        require(
            kind == key if key in CORE else kind in ("garden", "extension"),
            f"Invalid room kind: {key}",
        )
        places[key] = (r["col"], r["row"])
        purpose = r.get("purpose")
        if kind == "extension" or purpose is not None:
            require(
                isinstance(purpose, dict)
                and words(purpose.get("label"))
                and purpose.get("activity") in ACTIONS,
                f"Missing or invalid purpose: {key}",
            )
            require(
                all(number(purpose.get(k)) for k in ("x", "z", "yaw"))
                and abs(purpose["x"]) < 4
                and abs(purpose["z"]) < 3,
                f"Purpose must be on the floor: {key}",
            )
        stages, parts = r.get("stages", []), r.get("parts", [])
        require(
            isinstance(stages, list) and isinstance(parts, list),
            f"Invalid stages or parts: {key}",
        )
        if kind == "extension":
            require(stages and parts, f"Add construction stages and models: {key}")
        for stage in stages:
            require(
                isinstance(stage, dict)
                and words(stage.get("label"))
                and number(stage.get("seconds"))
                and stage["seconds"] > 0,
                f"Invalid construction stage: {key}",
            )
        for part in parts:
            require(
                isinstance(part, dict)
                and part.get("shape") in ("box", "cylinder", "sphere")
                and color(part.get("color")),
                f"Invalid model part: {key}",
            )
            require(
                triple(part.get("position"))
                and triple(part.get("size"))
                and min(part["size"]) > 0
                and triple(part.get("rotation", [0, 0, 0])),
                f"Invalid part transform: {key}",
            )
            require(
                type(part.get("stage")) is int and 0 <= part["stage"] < len(stages),
                f"Unknown part stage: {key}",
            )
            require(
                type(part.get("emissive", False)) is bool,
                f"Invalid emissive setting: {key}",
            )
    require(CORE <= places.keys(), "The existing six activity stations are required")
    require(
        all(v == 1 for v in Counter(places.values()).values()),
        "Two rooms share a grid cell",
    )
    graph = {k: set() for k in places}
    require(isinstance(data.get("doors"), list), "Missing door pairs")
    for pair in data["doors"]:
        require(
            isinstance(pair, list)
            and len(pair) == 2
            and all(isinstance(s, str) and s in places for s in pair),
            "Invalid door endpoints",
        )
        a, b = pair
        require(
            b not in graph[a]
            and sum(abs(x - y) for x, y in zip(places[a], places[b])) == 1,
            f"Door must connect adjacent rooms once: {pair}",
        )
        graph[a].add(b)
        graph[b].add(a)
    pending, visited = ["workroom"], set()
    while pending:
        k = pending.pop()
        if k not in visited:
            visited.add(k)
            pending.extend(graph[k] - visited)
    require(visited == set(places), "Every room needs a walking route to the workroom")
    return data
