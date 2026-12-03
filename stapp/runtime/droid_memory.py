"""Saved household object values and resident routines, protected by the property lock."""

from datetime import datetime, timedelta
from datetime import time as wall_time

from droid_manifest import require


def object_record(state, definition):
    key = definition["kind"] + "/" + definition["id"]
    saved = state.get("objectMemory", {}).get(key, {})
    result = dict(definition, version=saved.get("version", 0))
    if definition["kind"] == "fixture":
        result["location"] = {"room": definition["room"]}
    if "updatedAt" in saved:
        result.update(updatedAt=saved["updatedAt"], updatedBy=saved["updatedBy"])
    if definition["states"]:
        value = saved.get("state")
        result["state"] = (
            value if value in definition["states"] else definition["initial"]
        )
    places = {p["id"]: p["room"] for p in definition["placements"]}
    if places:
        place = saved.get("placement", "home")
        result["placement"] = place if place in places else "home"
        result["room"] = places[result["placement"]]
    return result


def projection(state, catalog):
    visible = {}
    for key, definition in catalog.items():
        record = object_record(state, definition)
        visible[key] = {
            field: record[field] for field in ("state", "placement") if field in record
        }
    return visible


def apply_change(state, definition, changes, at, actor, expected=None):
    before = object_record(state, definition)
    if expected is not None:
        require(
            type(expected) is int and expected >= 0, "Invalid expected object version"
        )
        require(
            expected == before["version"],
            "Object changed. Read its current version and retry.",
        )
    require(changes, "Supply a state or placement")
    if "state" in changes:
        require(
            changes["state"] in definition["states"],
            "Choose a declared state for " + definition["id"],
        )
    if "placement" in changes:
        require(
            any(p["id"] == changes["placement"] for p in definition["placements"]),
            "Choose a declared placement for " + definition["id"],
        )
    # Save explicit assignments even when they match today's authored default. A future release
    # can change that default, while the owner's last choice remains meaningful.
    key = definition["kind"] + "/" + definition["id"]
    saved = state.setdefault("objectMemory", {}).setdefault(key, {})
    if any(saved.get(k) != v for k, v in changes.items()):
        saved.update(
            changes, updatedAt=at, updatedBy=actor, version=before["version"] + 1
        )
    return object_record(state, definition)


def next_daily(at, after):
    """One occurrence per local date. A skipped spring-forward time runs after the gap."""
    hour, minute = map(int, at.split(":"))
    day = datetime.fromtimestamp(after).date()
    value = datetime.combine(day, wall_time(hour, minute)).timestamp()
    if value <= after:
        value = datetime.combine(
            day + timedelta(days=1), wall_time(hour, minute)
        ).timestamp()
    return value


def install_rules(state, manifest, now):
    old = state.get("objectTimers", {})
    timers = {}
    for rule in manifest.get("houseEvents", []):
        current = old.get(rule["id"])
        timers[rule["id"]] = (
            current
            if current and current["rule"] == rule
            else {
                "rule": rule,
                "next": next_daily(rule["at"], now),
            }
        )
    if timers or old:
        state["objectTimers"] = timers


def active_job(state):
    return next(
        (
            j
            for j in reversed(state["jobs"].values())
            if j["status"] in ("designing", "building")
        ),
        None,
    )


def display_objects(state, catalog, job, definitions, at):
    values = {"objects": projection(state, catalog)}
    if job and job["status"] == "building" and at < job["buildAt"]:
        _, base = definitions(job["baseRevision"])
        previous = projection(state, base)
        if previous != values["objects"]:
            values["baseObjects"] = previous
    return values


def record_frame(state, catalog, at, definitions):
    job = active_job(state)
    if (
        not job
        or "objectFrames" not in job
        or not job["startedAt"] <= at < job.get("clearAt", float("inf"))
    ):
        return
    frames = job["objectFrames"]
    values = display_objects(state, catalog, job, definitions, at)
    if not frames or any(
        frames[-1].get(k) != values.get(k) for k in ("objects", "baseObjects")
    ):
        frames.append({"at": at if frames else job["startedAt"], **values})


def advance_rules(state, catalog, now, definitions):
    # Apply missed assignments in time order, even after downtime. Resolve ties in authored order.
    timers = state["objectTimers"].values()
    while timers:
        timer = min(timers, key=lambda t: t["next"])
        at = timer["next"]
        if at > now:
            return
        rule = timer["rule"]
        changes = {key: rule[key] for key in ("state", "placement") if key in rule}
        apply_change(state, catalog[rule["object"]], changes, at, "resident")
        record_frame(state, catalog, at, definitions)
        timer["next"] = next_daily(rule["at"], at)
