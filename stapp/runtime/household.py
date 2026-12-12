"""Read-only household inputs for the droid. Only publish anonymous, bounded signals."""
import concurrent.futures
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import urllib.request

HOME = Path.home()
CONFIG = HOME / ".config/stapp"
DATA = Path(os.environ.get("STAPP_DATA", HOME / ".local/share/stapp"))
PERIOD = 10
FRESH = 45
VISITS = ("parcel", "washer", "printer", "movie", "game", "agents", "purifier")
STATES = {
    "busy": "busy", "printing": "busy", "paused": "paused",
    "completed": "done", "finished": "done", "idle": "idle", "ready": "idle",
    "stopped": "idle", "off": "idle", "error": "attention", "attention": "attention",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected redirect")


def fetch(url, headers):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(urllib.request.Request(url, headers=headers), timeout=3) as response:
        body = response.read(4_000_001)
        if len(body) > 4_000_000:
            raise ValueError("Response too large")
        return json.loads(body)


def home_states(rows, options):
    """Match only known devices. Never guess which of several washers to follow."""
    by_id = {row["entity_id"]: row for row in rows}
    states = {key: row["state"].lower() for key, row in by_id.items()
              if row["state"] not in ("unknown", "unavailable", "")}
    result = {}

    def single(field, prefix, suffix=""):
        if field in options:
            return options[field]
        matches = [key for key in by_id if key.startswith(prefix) and key.endswith(suffix)]
        return matches[0] if len(matches) == 1 else None

    washer = single("washer", "sensor.", "_status_p_2_2")
    value = states.get(washer)
    if value in STATES:
        result["washer"] = STATES[value]
        door = options.get("door", washer.removesuffix("_status_p_2_2") + "_door_state_p_2_9")
        if states.get(door, "").startswith(("closed", "open")):
            result["closed"] = states[door].startswith("closed")
        event = options.get("washEnd", washer.replace("sensor.", "event.", 1)
                            .removesuffix("_status_p_2_2") + "_wash_end_e_2_1")
        if event in states:
            try:
                result["washEnd"] = int(datetime.fromisoformat(by_id[event]["state"]).timestamp())
            except ValueError:
                pass
    fan = single("purifier", "fan.")
    if states.get(fan) in ("on", "off"):
        result["purifier"] = states[fan] == "on"
    weather = states.get(single("weather", "weather."))
    if weather:
        result["rain"] = weather in ("rainy", "pouring", "lightning-rainy", "snowy-rainy")
    for field in ("game", "movie", "parcel", "rain"):
        value = states.get(options.get(field))
        if value is not None:
            result[field] = value in ("on", "playing", "in_game", "delivered", "rainy", "pouring")
    if states.get(options.get("printer")) in STATES:
        result["printer"] = STATES[states[options["printer"]]]

    # A lit shade casts a pool of its actual colour. Off and unavailable differ.
    bulbs = options.get("bulbs", sorted(key for key in by_id if key.startswith("light.wiz_")))
    lights = []
    for key in bulbs[:3]:
        if states.get(key) not in ("on", "off"):
            lights.append(None)
            continue
        attrs = by_id[key]["attributes"]
        rgb = attrs.get("rgb_color") or [255, 202, 139]
        level = attrs.get("brightness") or 255
        lights.append([*rgb[:3], level if states[key] == "on" else 0])
    if any(lights) and all(light is None or (len(light) == 4 and all(
            type(n) is int and 0 <= n <= 255 for n in light)) for light in lights):
        result["lights"] = lights
    return result


def home_assistant(options):
    path = CONFIG / "homeassistant.json"
    if not path.exists():
        return {}
    ha = json.loads(path.read_text())
    rows = fetch(ha["api_url"].rstrip("/") + "/api/states", {"Authorization": "Bearer " + ha["token"]})
    entities = dict(options.get("entities", {}))
    if "bulbs" not in entities:
        # Match the order from Arrange bulbs, including renamed entities.
        try:
            order = load(CONFIG / "device-dashboard-lamp.json").get("bulbs")
            if order:
                registry = HOME / ".local/share/stapp-homeassistant/config/.storage/core.entity_registry"
                lights = {item["device_id"]: item["entity_id"] for item in load(registry)["data"]["entities"]
                          if item["platform"] == "wiz" and item["entity_id"].startswith("light.")}
                entities["bulbs"] = [lights[key] for key in order]
        except (OSError, KeyError, ValueError):
            pass
    return home_states(rows, entities)


def prusa(options):
    if "printer" in options.get("entities", {}):
        return {}
    path = HOME / ".local/share/prusa-connect/config/config.d/history.db"
    if not path.is_file():
        return {}
    # Connect Local records /state heartbeats even if /job/state hasn't changed.
    # Never infer a running job from the last historical job or an offline printer.
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)
    try:
        devices = db.execute("SELECT series_id FROM history_series WHERE metric='/state'").fetchall()
        if len(devices) != 1:
            return {}
        row = db.execute("SELECT at_us,text_value FROM history_sample WHERE series_id=? "
                         "ORDER BY at_us DESC LIMIT 1", devices[0]).fetchone()
        if row and row[1] and abs(time.time() - row[0] / 1e6) < 60:
            state = STATES.get(row[1].lower())
            return {"printer": state} if state else {}
        return {}
    finally:
        db.close()


def agents(options):
    raw = subprocess.check_output([HOME / ".local/bin/st", "agents", "list", "--json"],
                                  timeout=4, stderr=subprocess.DEVNULL)
    return {"agents": any(row.get("agent_status") == "working" for row in json.loads(raw))}


def jellyfin(options):
    if not options.get("jellyfinToken") or "movie" in options.get("entities", {}):
        return {}
    auth = ('MediaBrowser Client="ST Household", Device="ST host", DeviceId="st-household", '
            'Version="1.0", Token="' + options["jellyfinToken"] + '"')
    sessions = fetch("http://127.0.0.1:8096/Sessions", {"Authorization": auth})
    return {"movie": any((row.get("NowPlayingItem") or {}).get("Type") in ("Movie", "Episode", "Video")
                         and not (row.get("PlayState") or {}).get("IsPaused") for row in sessions)}


class Weather:
    """Optional coarse city coordinates, never inferred from private home data."""
    def __init__(self):
        self.next_try = 0
        self.rain = None

    def read(self, options):
        if "weatherLocation" not in options:
            return {}
        now = time.time()
        if now >= self.next_try:
            self.next_try = now + 600
            self.rain = None
            lat, lon = (round(float(v), 2) for v in options["weatherLocation"])
            current = fetch("https://api.open-meteo.com/v1/forecast?"
                            f"latitude={lat}&longitude={lon}&current=rain,showers&timeformat=unixtime",
                            {})["current"]
            if abs(current["time"] - now) > 1800:
                return {}
            self.rain = current["rain"] + current["showers"] > 0
        return {"rain": self.rain, "openMeteo": True} if self.rain is not None else {}


def steam(options):
    if "game" in options.get("entities", {}):
        return {}
    # Steam's per-game reaper wrapper stays alive for the lifetime of a launch.
    # Check only that process, without retaining titles, arguments or account IDs.
    for entry in Path("/proc").glob("[0-9]*/comm"):
        try:
            if entry.read_text().strip() != "reaper":
                continue
            args = entry.with_name("cmdline").read_bytes().split(b"\0")
            if b"SteamLaunch" in args and any(a.startswith(b"AppId=") for a in args):
                return {"game": True}
        except OSError:
            continue
    return {"game": False}


def project(previous, signals, now):
    """One clock for every panel. Edge notifications survive restarts, never cold starts."""
    if not 0 <= now - previous.get("sampledAt", -FRESH - 1) <= FRESH:
        previous = {}
    old = previous.get("signals", {})
    notices = [event for event in previous.get("notices", []) if now - event["at"] < 900]

    def notify(kind):
        notices.append({"kind": kind, "at": now})

    # Xiaomi can go straight to Off between polls. Its wash-end event is
    # authoritative, but often arrives one sample after the Completed state.
    ended = signals.get("washEnd", 0)
    recent_end = ended and previous and previous["sampledAt"] - PERIOD <= ended <= now and ended != old.get("washEnd")
    if (recent_end or (old.get("washer") in ("busy", "paused") and signals.get("washer") == "done")) and not any(
            n["kind"] == "washer" and now - n["at"] < 60 for n in notices):
        notify("washer")
    if old.get("printer") in ("busy", "paused", "attention") and signals.get("printer") == "done":
        notify("printer")
    if old.get("printer") in ("busy", "paused") and signals.get("printer") == "attention":
        notify("attention")
    for key in ("parcel", "rain"):
        if old.get(key) is False and signals.get(key) is True:
            notify(key)
    # Only remind if the door has continuously been observed closed since completion.
    pending = previous.get("laundryAt")
    if any(n["kind"] == "washer" and n["at"] == now for n in notices):
        pending = now
    if not signals.get("closed") or signals.get("washer") not in ("done", "idle"):
        pending = None
    if pending and now - pending >= 600:
        notify("laundry")
        pending = None

    # Short excursions leave time for ordinary life. Rotate active sources fairly.
    active = [k for k in VISITS if signals.get(k) in (True, "busy")]
    visits = {k: t for k, t in previous.get("lastVisit", {}).items() if k in active}
    trip = previous.get("trip")
    if trip and trip["kind"] not in active:
        trip = {**trip, "end": min(trip["end"], max(now + 35, trip["start"] + 65))}
    if trip and now >= trip["end"]:
        trip = None
    if not trip and active:
        kind = min(active, key=lambda k: visits.get(k, 0))
        if kind not in visits or now - visits[kind] >= 600:
            trip = {"kind": kind, "start": now + 6, "end": now + 136}
            visits[kind] = now
    return {"sampledAt": now, "signals": signals, "notices": notices[-8:],
            "trip": trip, "lastVisit": visits, "laundryAt": pending}


def load(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return {}


def run():
    path = DATA / "household.json"
    options = load(CONFIG / "household.json")
    previous = load(path)
    sources = [fn for fn in (home_assistant, prusa, jellyfin, agents, steam)
               if fn.__name__ not in options.get("disabled", [])]
    weather = Weather()
    failed = set()
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        while True:
            start = time.monotonic()
            signals = {}
            futures = {fn: pool.submit(fn, options) for fn in sources}
            for fn, future in futures.items():
                try:
                    signals.update(future.result())
                    failed.discard(fn)
                except Exception as exc:
                    if fn not in failed:
                        logging.warning("%s unavailable (%s)", fn.__name__, type(exc).__name__)
                        failed.add(fn)
            if "rain" not in signals and "weatherLocation" in options:
                try:
                    signals.update(weather.read(options))
                except (KeyError, OSError, TypeError, ValueError):
                    pass
            previous = project(previous, signals, int(time.time()))
            with tempfile.NamedTemporaryFile("w", dir=DATA, delete=False) as out:
                json.dump(previous, out, separators=(",", ":"))
            os.replace(out.name, path)
            time.sleep(max(1, PERIOD - (time.monotonic() - start)))


if __name__ == "__main__":
    run()
