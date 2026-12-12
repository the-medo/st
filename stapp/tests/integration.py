"""Run against a real STapp daemon in a temporary directory."""

import base64
import concurrent.futures
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import uuid
from unittest.mock import patch
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "runtime"))
from transport import rpc


def isolated_room(test, clef_responses):
    """Start a temporary room coordinator with a fixture in place of Clef's HTTP endpoint."""
    config = patch.dict(
        os.environ,
        STAPP_ROOM_REPLY_SCRIPT=str(root / "tests/fixtures/room_clef.py"),
        STAPP_ROUTER="clef-flash",
    )
    config.start()
    test.addCleanup(config.stop)
    server = Daemon()
    test.addCleanup(server.doCleanups)
    server.setUp()
    test.assertEqual(os.environ["STAPP_SOCKET"], str(server.data / "control.sock"))
    (server.data / "clef-responses.json").write_text(json.dumps(clef_responses))
    return server


class Daemon(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        transport = patch.dict(os.environ, STAPP_DATA=str(self.data), STAPP_SOCKET=str(self.data / "control.sock"))
        transport.start()
        self.addCleanup(transport.stop)
        os.environ.pop("STAPP_SSH", None)
        self.env = dict(
            os.environ,
            STAPP_DATA=str(self.data),
            STAPP_PORT=str(self.port),
            STAPP_WEB=str(root / "apps/kiosk/dist"),
            STAPP_OWNER="test",
            STAPP_PANEL_KEY="test-panel",
            STAPP_OVERLAP="1",
            STAPP_PROJECTS_ROOT=str(self.data / "projects"),
            STAPP_MONITOR_CONFIG=str(self.data / "monitor.json"),
            XDG_RUNTIME_DIR=str(self.data),
        )
        self.start()

    def start(self):
        self.proc = subprocess.Popen([root / "target/release/stappd"], env=self.env)
        self.addCleanup(self.stop)
        for attempt in range(100):
            if self.proc.poll() is not None:
                self.fail("Daemon exited")
            try:
                with urllib.request.urlopen(self.url + "/api/health", timeout=0.1):
                    return
            except OSError:
                time.sleep(0.02)
        self.fail("Daemon failed readiness")

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            self.proc.wait(timeout=5)

    def rpc(self, msg, device):
        expected = str(self.data / "control.sock")
        self.assertEqual(os.environ.get("STAPP_SOCKET"), expected, "Refusing RPC outside fixture")
        self.assertFalse(os.environ.get("STAPP_SSH"), "Refusing SSH from daemon fixture")
        return rpc(msg, device)

    def ask(self, device, text, **extra):
        msg = {"op": "ask", "id": str(uuid.uuid4()), "text": text, **extra}
        self.rpc(msg, device)
        return msg

    def event(self, job, kind, text=""):
        return self.rpc(
            {
                "op": "worker_event",
                "id": job["id"],
                "claim": job["claim"],
                "kind": kind,
                "text": text,
            },
            "owner",
        )

    def tool(self, tool_name, **args):
        return self.rpc({"op": "tools", "name": tool_name, "args": args}, "owner")

    def http(self, path, token=None, body=None):
        headers = {"Authorization": "Bearer " + token} if token else {}
        request = urllib.request.Request(self.url + path, data=body, headers=headers)
        with urllib.request.urlopen(request, timeout=3) as response:
            return response.read(), response.headers

    def test_household_requires_auth_and_fresh_data(self):
        with self.assertRaises(urllib.error.HTTPError) as failed:
            self.http("/api/household")
        self.assertEqual(failed.exception.code, 401)
        path = self.data / "household.json"
        for invalid in ("", "{}", '{"sampledAt":1}', "x"*9000):
            path.write_text(invalid)
            self.assertIsNone(json.loads(self.http("/api/household", "test-panel")[0]))
        value = {"sampledAt": int(time.time()), "signals": {"washer": "busy"}}
        path.write_text(json.dumps({**value, "lastVisit":{}, "laundryAt":1,
                                   "signals":{**value["signals"], "closed": True, "washEnd":1}}))
        body, headers = self.http("/api/household", "test-panel")
        self.assertEqual(json.loads(body), value)
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_attention_stream_bypasses_slow_planner(self):
        self.stop()
        # The planner accepts connections but never produces its first calendar response.
        with socket.socket(socket.AF_UNIX) as stalled:
            path = str(self.data / "slow-planner.sock")
            stalled.bind(path)
            stalled.listen()
            self.env["STAPP_PLANNER_SOCKET"] = path
            self.start()
            req = urllib.request.Request(self.url + "/api/events?attention=true",
                                         headers={"Authorization":"Bearer test-panel"})
            with urllib.request.urlopen(req, timeout=2) as events:
                def attention():
                    self.assertTrue(next(line for line in events if line.startswith(b"event:")).strip().endswith(b"attention"))
                    return int(next(line for line in events if line.startswith(b"data:"))[5:])
                self.assertEqual(attention(), 0)
                token = str(uuid.uuid4())
                self.assertTrue(self.rpc({"op":"wake","id":token}, "pc")["accepted"])
                self.assertGreater(attention(), time.time()*1000)
                self.rpc({"op":"release_wake","id":token}, "pc")
                self.assertEqual(attention(), 0)

    def test_wake_shows_listening_until_capture_finishes(self):
        def until():
            return json.loads(self.http("/api/display", "test-panel")[0])["listeningUntil"]
        self.assertEqual(until(), 0)
        self.assertTrue(self.rpc({"op":"wake","id":str(uuid.uuid4())}, "pc")["accepted"])
        self.assertGreater(until(), time.time()*1000)
        self.rpc({"op":"voice_sync","report":{"state":"transcribing"},"acks":[]}, "pc")
        self.assertEqual(until(), 0)

    def test_led_selection_stream(self):
        path = "/api/events?selection_only=true"
        with self.assertRaises(urllib.error.HTTPError) as denied:
            self.http(path)
        with denied.exception as response:
            self.assertEqual(response.code, 401)
        display = json.loads(self.http("/api/display", "test-panel")[0])
        request = urllib.request.Request(self.url + path, headers={"Authorization": "Bearer test-panel"})
        with urllib.request.urlopen(request, timeout=5) as response:
            selections = (json.loads(line[5:]) for line in response if line.startswith(b"data:"))
            self.assertEqual(next(selections), {key: display[key] for key in ("view", "spec")})
            for view in ("robot", "clock"):
                with self.subTest(view=view):
                    selected = self.set_display({"name": view})
                    event = next(selections)
                    self.assertEqual(event, {"view": view, "spec": selected["spec"]})
                    if view == "robot":
                        self.assertEqual(event["spec"]["model"], "robot")

    def set_display(self, value, token="test-panel"):
        request = urllib.request.Request(
            self.url + "/api/display",
            data=json.dumps(value).encode(),
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
        )
        with urllib.request.urlopen(request, timeout=3) as response:
            return json.load(response)

    def test_shared_theme_survives_restart(self):
        select = self.set_display
        original = json.loads(self.http("/api/display", "test-panel")[0])
        self.assertEqual(original["theme"], "alpenglow")
        themed = select({"theme": "dune"})
        self.assertEqual(themed["view"], original["view"])
        self.assertEqual(themed["revision"], original["revision"] + 1)
        self.assertEqual(select({"theme": "dune"})["revision"], themed["revision"])
        self.assertEqual(select({"name": "clock"})["theme"], "dune")
        for body, token, expected in [
            ({"theme": "bogus"}, "test-panel", 400),
            ({"theme": "canopy"}, "wrong", 401),
        ]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                select(body, token)
            self.assertEqual(error.exception.code, expected)
            error.exception.close()
        self.stop()
        self.start()
        state = json.loads(self.http("/api/display", "test-panel")[0])
        self.assertEqual((state["theme"], state["view"]), ("dune", "clock"))

    def test_faceplate_link_from_another_site(self):
        self.stop()
        web = self.data / "web"
        workshop = web / "droid-world" / "workshop" / "index.html"
        workshop.parent.mkdir(parents=True)
        (web / "index.html").write_text("<title>House map</title>")
        workshop.write_text("<title>Model workshop</title>")
        self.env["STAPP_WEB"] = str(web)
        self.start()

        link = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
        path = "/?house=map"
        gallery = "/droid-world/workshop/index.html"
        for target, dest, title in [
            (path, "document", b"House map"),
            (path, "empty", b"House map"),
            (gallery, "document", b"Model workshop"),
        ]:
            with self.subTest(target=target, dest=dest):
                req = urllib.request.Request(self.url + target, headers=link | {"Sec-Fetch-Dest": dest})
                with urllib.request.urlopen(req, timeout=3) as response:
                    self.assertEqual(response.headers.get_content_type(), "text/html")
                    self.assertIn(title, response.read())

        for target, method, headers in [
            (path, "GET", {"Sec-Fetch-Dest": "iframe"}),
            (path, "GET", {"Sec-Fetch-Mode": "cors"}),
            (path, "GET", {"Origin": "https://other.invalid"}),
            (path, "GET", {"Host": "other.invalid"}),
            (path, "POST", {}),
            (gallery, "GET", {"Sec-Fetch-Dest": "iframe"}),
            ("/droid-world/workshop/models.js", "GET", {}),
            ("/droid-world/state.json", "GET", {"Sec-Fetch-Dest": "empty"}),
            ("/api/display", "GET", {}),
        ]:
            with self.subTest(target=target, method=method, headers=headers):
                request = urllib.request.Request(self.url + target, headers=link | headers, method=method)
                with self.assertRaises(urllib.error.HTTPError) as error:
                    urllib.request.urlopen(request, timeout=3)
                self.assertEqual(error.exception.code, 403)
                error.exception.close()

    def test_house_camera_and_lighting(self):
        def cli(*args):
            output = subprocess.check_output(
                [root / "target/release/st", "faceplate", "house", *args, "--json"],
                env=self.env, text=True, timeout=5,
            )
            return json.loads(output)

        self.set_display({"name": "clock"})
        # Migrate an existing household with its own view selection.
        self.stop()
        with sqlite3.connect(self.data / "stapp.sqlite") as db:
            db.execute("DROP TABLE panel_house")
            db.execute("PRAGMA user_version=9")
        self.start()
        defaults = {"camera": "follow", "lighting": "auto"}
        self.assertEqual(cli(), defaults)
        request = urllib.request.Request(self.url + "/api/events",
                                         headers={"Authorization": "Bearer test-panel"})
        with urllib.request.urlopen(request, timeout=5) as events:
            def read_snapshot():
                return json.loads(next(line for line in events if line.startswith(b"data:"))[5:])
            initial = read_snapshot()
            self.assertEqual(initial["house"], defaults)
            self.assertEqual(cli("watch", "greenhouse"), {"camera": "greenhouse", "lighting": "auto"})
            updated = read_snapshot()
        self.assertEqual(updated["revision"], initial["revision"] + 1)
        self.assertEqual(updated["house"]["camera"], "greenhouse")
        self.assertEqual(updated["view"], "clock")

        state = self.set_display({"house": {"lighting": "night"}})
        self.assertEqual(state["house"], {"camera": "greenhouse", "lighting": "night"})
        self.assertEqual(self.set_display({"house": state["house"]})["revision"], state["revision"])
        for invalid in [
            {"house": {}}, {"house": None}, {"house": {"camera": "garage"}},
            {"house": {"lighting": None}}, {"house": {"room": "patio"}},
            {"house": {"camera": "reading", "lighting": "unknown"}},
            {"house": {"camera": "patio"}, "name": "robot"},
            {"house": {"lighting": "day"}, "theme": "canopy"},
        ]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.set_display(invalid)
            self.assertEqual(error.exception.code, 400)
            error.exception.close()
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.set_display({"house": {"camera": "patio"}}, token="unpaired")
        self.assertEqual(error.exception.code, 401)
        error.exception.close()
        self.assertEqual(cli(), state["house"])
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            jobs = [pool.submit(cli, "lights", "day"), pool.submit(self.set_display, {"house": {"camera": "workroom"}})]
            for job in jobs:
                job.result()
        self.stop()
        self.start()
        self.assertEqual(cli(), {"camera": "workroom", "lighting": "day"})
        self.assertEqual(cli("follow"), {"camera": "follow", "lighting": "day"})
        self.assertEqual(cli("lights", "auto"), defaults)
        self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["view"], "clock")

    def test_published_house_rooms_and_isolated_release_headers(self):
        self.tool("set_house", camera="patio", lighting="day")
        self.stop()
        # Start from an actual v10 camera table so migration must preserve its settings.
        with sqlite3.connect(self.data / "stapp.sqlite") as db:
            db.execute("DROP TABLE panel_house")
            db.executescript((root / "apps/stappd/migrations/010.sql").read_text())
            db.execute("UPDATE panel_house SET camera='patio', lighting='day' WHERE panel_id=1")
        web = self.data / "web"
        world = web / "droid-world"
        release = world / "releases" / "example"
        release.mkdir(parents=True)
        (web / "index.html").write_text("shell")
        (release / "index.html").write_text("release")
        state = world / "state.json"
        state.write_text(json.dumps({"revision": "example", "rooms": ["observatory"]}))
        self.env["STAPP_WEB"] = str(web)
        self.start()
        self.assertEqual(self.tool("get_house"), {"camera": "patio", "lighting": "day"})
        value = subprocess.check_output([root / "target/release/st", "faceplate", "house",
                                         "watch", "observatory", "--json"], env=self.env, text=True)
        self.assertEqual(json.loads(value), {"camera": "observatory", "lighting": "day"})
        self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["house"], json.loads(value))
        csp = ("sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
               "style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; "
               "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
        for path in ("/droid-world/releases/example/index.html", "/droid-world/releases/example/",
                     "/%64roid-world/%72eleases/example/index.html", "/droid-world/./releases/example/index.html"):
            with self.subTest(path=path):
                data, headers = self.http(path)
                self.assertEqual(data, b"release")
                self.assertEqual(headers["Content-Security-Policy"], csp)
                self.assertIn("immutable", headers["Cache-Control"])
        self.assertEqual(self.http("/droid-world/state.json")[1]["Cache-Control"], "no-store")
        revision = "a" * 24
        archived = world / "releases" / revision
        archived.mkdir()
        (archived / "index.html").write_text("<html><head></head><body>original release</body></html>")
        playback, playback_headers = self.http(f"/droid-world/replay-release/{revision}/index.html")
        self.assertEqual(playback_headers["Content-Security-Policy"], csp)
        self.assertIn(b"window.Date", playback)
        self.assertIn(b"original release", playback)
        self.assertNotIn(b"window.Date", self.http(f"/droid-world/releases/{revision}/index.html")[0])
        self.assertNotEqual(self.http("/")[1]["Content-Security-Policy"], csp)
        state.write_text(json.dumps({"revision": "next", "rooms": ["library"]}))
        with self.assertRaises(ValueError):
            self.tool("set_house", camera="observatory")
        self.assertEqual(self.tool("set_house", camera="library")["camera"], "library")
        self.stop()
        self.start()
        self.assertEqual(self.tool("get_house")["camera"], "library")

    def test_droid_cli_and_voice_lease(self):
        self.stop()
        self.env["STAPP_DROID_HELPER"] = str(root / "tests/fixtures/droid_rpc.py")
        self.start()
        def cli(*args):
            return json.loads(subprocess.check_output([root / "target/release/st", "droid", *args],
                                                      env=self.env, text=True, timeout=5))
        def requests():
            return [json.loads(line) for line in (self.data / "helper-requests.jsonl").read_text().splitlines()]
        build = cli("query", "Add a synthetic telescope")
        self.assertEqual(build["status"], "queued")
        ident = str(uuid.UUID(build["id"]))
        self.assertEqual(build, cli("query", "Add a synthetic telescope", "--id", ident))
        for args in (("status",), ("status", ident), ("preview",), ("preview", ident),
                     ("publish",), ("publish", ident), ("undo",)):
            cli(*args)
            self.assertEqual(requests()[-1], {"op": args[0], "device": "owner",
                                              **({"id": ident} if len(args) > 1 else {})})
        self.assertEqual(self.tool("list_views")["view"], "home")
        failed = cli("status", "00000000-0000-0000-0000-000000000001")
        self.assertEqual(failed["status"], "failed")
        self.assertEqual(failed["error"], "Synthetic build failed")
        with self.assertRaisesRegex(ValueError, "Synthetic builder unavailable"):
            self.tool("droid_query", prompt="Reject this synthetic request")
        self.ask("room", "Add a synthetic greenhouse")
        job = self.rpc({"op":"claim_job"}, "owner")
        request = {"op": "tools", "name": "droid_query", "args": {"prompt": "Synthetic greenhouse", "reply_language":"cs"},
                   "job": job["id"], "claim": job["claim"], "key": "first"}
        receipt = self.rpc(request, "room")
        self.assertEqual(receipt["event"], "enrolled")
        self.assertEqual(receipt["id"], job["id"])
        self.assertIn("požadavek", receipt["receipt"])
        self.assertEqual(self.rpc(dict(request, key="retry"), "room"), receipt)
        calls = requests()[-2:]
        self.assertEqual(calls[0], calls[1])
        self.assertEqual(calls[0]["request_key"], f"voice/room/{job['id']}")
        self.assertEqual(calls[0]["device"], "room")
        self.assertEqual(calls[0]["prompt"], "Add a synthetic greenhouse")
        self.assertEqual(self.rpc(dict(request, args={"reply_language":"cs"}), "room"), receipt)
        # Run through the actual forced-command bridge, including a spoofed client role.
        messages = [dict(request, device="owner"),
                    {"device":"owner", "op":"tools", "name":"droid_publish", "args":{}}]
        lines = subprocess.check_output([root / "target/release/st", "--device", "room", "bridge"],
                                        input="".join(json.dumps(msg)+"\n" for msg in messages),
                                        env=self.env, text=True, timeout=5).splitlines()
        self.assertEqual(json.loads(lines[0])["result"], receipt)
        self.assertIn("owner CLI", json.loads(lines[1])["error"])
        count = len(requests())
        for device, invalid in (
            ("room", dict(request, claim="wrong")), ("pc", request),
            ("room", dict(request, args={"prompt":"Hi", "device":"owner"})),
            ("room", dict(request, args={"prompt":"Hi", "id":ident})),
            ("owner", dict(request, name="droid_publish", args={})),
            ("room", dict(request, name="droid_preview", args={})),
            ("room", {"op":"tools", "name":"droid_query", "args":{"prompt":"Unbound"}}),
            ("pc", {"op":"tools", "name":"droid_undo", "args":{}}),
        ):
            with self.subTest(device=device, request=invalid), self.assertRaises(ValueError):
                self.rpc(invalid, device)
        self.assertEqual(len(requests()), count)
        self.event(job, "completed", receipt["receipt"])
        with self.assertRaises(ValueError):
            self.rpc(request, "room")
        self.assertEqual(self.rpc({"op":"inbox"}, "pc"), [])

    def test_droid_steering_replay_and_proposal_delivery(self):
        self.stop()
        self.env["STAPP_DROID_HELPER"] = str(root / "tests/fixtures/droid_rpc.py")
        self.start()
        def cli(*args):
            return json.loads(subprocess.check_output([root / "target/release/st", "droid", *args],
                                                      env=self.env, text=True, timeout=5))
        def requests():
            return [json.loads(line) for line in (self.data / "helper-requests.jsonl").read_text().splitlines()]
        self.ask("room","Build a bright studio")
        build = self.rpc({"op":"claim_job"}, "owner")
        def tool(job, name, args):
            return {"op":"tools", "name":name, "args":args, "job":job["id"], "claim":job["claim"], "key":"attempt"}
        self.rpc(tool(build,"droid_query",{}), "room")
        self.event(build,"completed","Received.")
        self.stop()
        proposal = "I’ll put a drafting desk beneath a north-facing window."
        (self.data / "builder-plan").write_text(proposal)
        self.start()
        for attempt in range(90):
            notices = [event for event in self.rpc({"op":"inbox"},"room") if event["kind"] == "droid_proposal"]
            if notices:
                break
            time.sleep(.1)
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]["id"], build["id"])
        self.assertEqual(notices[0]["payload"]["speech_text"], proposal)
        self.assertEqual(self.rpc({"op":"inbox"},"phone"), [])
        self.stop()
        self.start()
        self.assertEqual(len([e for e in self.rpc({"op":"inbox"},"room") if e["kind"] == "droid_proposal"]), 1)

        cli("steer", "Use oak", "--id", build["id"])
        first = requests()[-1]
        cli("steer", "Use oak", "--id", build["id"])
        second = requests()[-1]
        self.assertEqual(first["prompt"], "Use oak")
        self.assertEqual(first["id"], build["id"])
        self.assertNotEqual(first["request_key"], second["request_key"])
        self.assertEqual(cli("replay", build["id"])["id"], build["id"])
        self.assertTrue(cli("replay")["url"].endswith("0033"))
        self.ask("room","Please change the design to cedar.")
        steer = self.rpc({"op":"claim_job"}, "owner")
        action = tool(steer, "droid_steer", {"id":build["id"]})
        self.rpc(action, "room")
        self.rpc(dict(action, key="new-model-call-id", args={"id":build["id"],"prompt":"Invented plans"}),"room")
        first, second = requests()[-2:]
        self.assertEqual(first, second)
        self.assertEqual(second["prompt"], "Please change the design to cedar.")
        self.assertEqual(second["request_key"], f"voice/steer/room/{steer['id']}")
        with self.assertRaises(ValueError):
            self.rpc(action,"pc")
        self.assertEqual(self.rpc(tool(steer,"droid_replay",{}), "room")["revision"],"abc")
        self.assertEqual(self.tool("list_views")["view"], "home")

    def test_virtual_object_commands_through_real_property_helper(self):
        self.stop()
        prop = self.data / "property"
        source = prop / "source"
        web = self.data / "virtual-web"
        source.mkdir(parents=True)
        web.mkdir()
        (web / "index.html").write_text("Temporary faceplate.")
        # Substitute only the renderer. The real property service owns the
        # published catalog, durable object changes, CAS and retry receipts.
        renderer = self.data / "render"
        renderer.write_text('#!/bin/sh\nset -eu\nmkdir -p "$2"\ncp "$1/property.json" "$2/index.html"\n')
        renderer.chmod(0o700)
        names = ["greenhouse", "patio", "reading", "kitchen", "workroom", "charging"]
        rooms = [dict(id=name, name=name, kind=name, row=0, col=i,
                      **dict.fromkeys(("ink","paper","wall","floor"), "#bbbbbb")) for i, name in enumerate(names)]
        placement = {"room":"reading", "station":{"x":1,"z":0,"yaw":0}, "position":[1,0,0], "yaw":0}
        lamp = {"id":"lamp", "name":"Test lantern", "states":["off","on"], "initial":"off",
                "home":placement, "placements":{"shelf":dict(placement,room="workroom")},
                "parts":[{"shape":"box","color":"#fff000","size":[1,1,1],"position":[0,0,0]}]}
        (source / "property.json").write_text(json.dumps({"version":1,"rooms":rooms,
           "doors":list(zip(names,names[1:])), "possessions":[lamp]}))
        self.env.update(STAPP_DROID_CONFIG=str(self.data/"config"), STAPP_DROID_REPO=str(self.data),
                        STAPP_DROID_ROOT=str(prop), STAPP_DROID_HELPER=str(root/"runtime/droid_property.py"),
                        STAPP_DROID_BUILD=str(renderer), STAPP_WEB=str(web))
        self.start()
        def cli(*args):
            return json.loads(subprocess.check_output([root / "target/release/st","droid",*args],
                                                      env=self.env, text=True, timeout=8))
        cli("publish")
        inventory = cli("objects")["objects"]
        item = cli("objects","lamp")["object"]
        self.assertEqual(inventory, [item])
        self.assertEqual(item["state"], "off")
        result = cli("set","lamp","--state","on","--place","shelf","--expected-version",str(item["version"]))["object"]
        self.assertEqual((result["state"], result["placement"], result["room"]), ("on","shelf","workroom"))
        self.assertEqual(result["version"], item["version"] + 1)
        for args in ({"object":"lamp", "expectedVersion":result["version"]},
                     {"object":"lamp","placement":"ceiling"}, {"object":"lamp","state":"off","expectedVersion":-1},
                     {"object":"lamp","state":"off","expectedVersion":item["version"]},
                     {"object":"lamp","device":"owner","state":"off"}, {"object":"../private","state":"on"}):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.tool("droid_set_object", **args)
        self.assertEqual(cli("objects","lamp")["object"], result)
        self.ask("room","Turn off the lantern inside the droid’s virtual home.")
        job = self.rpc({"op":"claim_job"}, "owner")
        update = {"op":"tools", "name":"droid_set_object", "args":{"object":"lamp","state":"off",
                  "expectedVersion":result["version"]}, "job":job["id"], "claim":job["claim"], "key":"first"}
        for device, invalid in (("pc",update), ("room",dict(update,claim="wrong")),
                                ("room",{"op":"tools","name":"droid_objects","args":{}})):
            with self.assertRaises(ValueError):
                self.rpc(invalid,device)
        receipt = self.rpc(update,"room")
        self.assertEqual(receipt["object"]["state"],"off")
        self.assertEqual(self.rpc(dict(update,key="retry"),"room"), receipt)
        back = self.rpc(dict(update,args={"object":"lamp","placement":"home"},
                             key="second-object-action"),"room")["object"]
        self.assertEqual((back["room"],back["state"]),("reading","off"))
        self.assertEqual(back["version"], receipt["object"]["version"] + 1)
        self.stop()
        self.start()
        self.assertEqual(self.rpc(dict(update,key="retry-after-restart"),"room"), receipt)
        self.assertEqual(cli("objects","lamp")["object"],back)

    def edit(self, record_id, patch, token="test-panel"):
        req = urllib.request.Request(
            f"{self.url}/api/records/{record_id}",
            data=json.dumps(patch).encode(),
            headers={
                "Authorization": "Bearer " + token,
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(req) as response:
            return json.load(response)

    def test_record_edits_are_durable_and_reject_stale_writers(self):
        task = self.tool(
            "save_record",
            kind="task",
            title="Milk",
            starts="2026-11-17T12:00",
            zone="Europe/Budapest",
        )["id"]
        event = self.tool(
            "save_record",
            kind="event",
            title="Coffee",
            starts="2026-11-16T10:30",
            zone="Europe/Budapest",
        )["id"]

        def row(state, id):
            return next(r for r in state["records"] if r["id"] == id)

        self.edit(task, {"version": 0, "done": True})
        renamed = row(self.edit(task, {"version": 1, "title": "Oat milk"}), task)
        self.assertEqual(
            (renamed["done"], renamed["starts"], renamed["zone"]),
            (True, "2026-11-17T12:00", "Europe/Budapest"),
        )
        self.assertEqual(
            row(self.edit(task, {"version": 2, "done": False}), task)["done"], False
        )
        for id, patch, token, status in [
            (task, {"version": 1, "title": "stale"}, "test-panel", 409),
            (task, {"version": 3, "title": "unauthorized"}, "wrong-token", 401),
            (event, {"version": 0, "title": "different"}, "test-panel", 400),
            (task, {"version": 3, "title": "task", "body": "no"}, "test-panel", 400),
            (9999, {"version": 0, "done": True}, "test-panel", 404),
        ]:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.edit(id, patch, token)
            self.assertEqual(error.exception.code, status)
            error.exception.close()

    def test_migration_detaches_notes_from_faceplate(self):
        self.stop()
        path = self.data / "stapp.sqlite"
        for suffix in ["", "-wal", "-shm"]:
            Path(str(path) + suffix).unlink(missing_ok=True)
        with sqlite3.connect(path) as db:
            db.executescript((root / "apps/stappd/migrations/001.sql").read_text())
            db.executescript((root / "apps/stappd/migrations/002.sql").read_text())
            db.execute(
                "INSERT INTO records(kind,title) VALUES('note','Old faceplate note')"
            )
        self.start()
        snap = json.loads(self.http("/api/display", "test-panel")[0])
        self.assertNotIn("notes", snap["spec"]["widgets"])
        self.assertEqual([r for r in snap["records"] if r["kind"] == "note"], [])

    def test_device_delivery_and_resume(self):
        pc = self.ask("pc", "private")
        room = self.ask("room", "living room")
        rpc(pc, "pc")
        first = rpc({"op": "claim_job"}, "owner")
        second = rpc({"op": "claim_job"}, "owner")
        self.assertEqual((first["id"], second["id"]), (pc["id"], room["id"]))
        self.event(second, "completed", "room only")
        self.event(first, "thread", "thread-for-pc")
        self.event(first, "question", "Which list?")
        self.assertEqual(rpc({"op": "pending"}, "pc")[0]["id"], pc["id"])
        self.assertEqual(rpc({"op": "pending"}, "room"), [])
        with self.assertRaises(ValueError):
            rpc({"op": "answer", "id": pc["id"], "text": "other"}, "room")
        self.stop()
        self.start()
        rpc({"op": "answer", "id": pc["id"], "text": "Saturday"}, "pc")
        self.assertEqual(self.event(first, "poll"), "Saturday")
        self.event(first, "completed", "pc only")
        self.assertEqual(
            [e["text"] for e in rpc({"op": "inbox"}, "room")], ["Got it.", "room only"]
        )
        self.assertEqual(
            [e["kind"] for e in rpc({"op": "inbox"}, "pc")],
            ["accepted", "question", "completed"],
        )
        self.assertEqual(
            json.loads(self.http("/api/display", "test-panel")[0])["room_reply"],
            "room only",
        )
        with self.assertRaises(ValueError):
            rpc(pc, "room")
        self.ask("pc", "continue", parent=pc["id"])
        self.assertEqual(rpc({"op": "claim_job"}, "owner")["thread"], "thread-for-pc")


    def test_cli_notes_and_requests_are_versioned_and_scoped(self):
        env = dict(self.env, STAPP_SOCKET=str(self.data / "control.sock"), STAPP_DEVICE="owner")
        env.pop("STAPP_SSH", None)
        def cli(*args, input=None, ok=True):
            result = subprocess.run([root / "target/release/st", *args], env=env, input=input,
                                    capture_output=True, text=True, timeout=5)
            if ok:
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout)
            self.assertNotEqual(result.returncode, 0)
            return result.stderr
        note = cli("notes", "add", "Printer", "--notebook", "Workshop", "--tag", "3d", "--pin", "--body-file", "-", input="Use PETG\nCheck nozzle")
        self.assertTrue(note["is_pinned"])
        self.assertEqual(cli("notes", "list", "--pinned")[0]["id"], note["id"])
        edited = cli("notes", "edit", str(note["id"]), "--title", "Printer setup", "--unpin")
        self.assertEqual(edited["body"], note["body"])
        self.assertFalse(edited["is_pinned"])
        self.assertEqual(cli("notes", "list", "--pinned"), [])
        self.assertGreater(edited["version"], note["version"])
        self.assertIn("changed", cli("notes", "edit", str(note["id"]), "--version", str(note["version"]), "--body", "stale", ok=False))
        self.assertEqual(cli("notes", "list", "--search", "petg")[0]["title"], "Printer setup")
        self.assertEqual(cli("notes", "list", "--notebook", "Workshop", "--tag", "3d")[0]["id"], note["id"])
        self.assertEqual(cli("notes", "tags", "list")[0]["name"], "3d")

        # Notebook rename & add/delete with --move-to
        nb = next(nb for nb in cli("notes", "notebooks", "list") if nb["name"] == "Workshop")
        renamed_nb = cli("notes", "notebooks", "rename", str(nb["id"]), "Lab")
        self.assertEqual(renamed_nb["name"], "Lab")
        target_nb = cli("notes", "notebooks", "add", "Archive")
        self.assertTrue(cli("notes", "notebooks", "delete", str(nb["id"]), "--move-to", str(target_nb["id"]))["deleted"])
        self.assertEqual(cli("notes", "get", str(note["id"]))["notebook_name"], "Archive")

        # Clear tags & attachments add/delete
        cleared = cli("notes", "edit", str(note["id"]), "--clear-tags")
        self.assertEqual(cleared["tags"], [])
        sample = self.data / "sample.png"
        sample.write_bytes(b"\x89PNG\r\n\x1a\ncli-attachment")
        att = cli("notes", "attachments", "add", str(note["id"]), str(sample))
        self.assertEqual(att["mime"], "image/png")
        self.assertEqual(len(cli("notes", "get", str(note["id"]))["attachments"]), 1)
        self.assertTrue(cli("notes", "attachments", "delete", att["id"])["deleted"])

        # Soft delete -> trashed -> restore -> delete -> empty trash
        self.assertTrue(cli("notes", "delete", str(note["id"]))["deleted"])
        self.assertEqual(cli("notes", "list"), [])
        self.assertEqual(cli("notes", "list", "--trashed")[0]["id"], note["id"])
        restored = cli("notes", "edit", str(note["id"]), "--restore")
        self.assertFalse(restored["is_trashed"])
        self.assertEqual(len(cli("notes", "list")), 1)
        self.assertTrue(cli("notes", "delete", str(note["id"]))["deleted"])
        self.assertEqual(cli("notes", "trash", "empty")["deleted"], 1)
        self.assertEqual(cli("notes", "list", "--trashed"), [])
        self.assertIn("Planner unavailable", cli("tasks", "add", "Must not fall back to SQLite", ok=False))
        for device in ("pc", "room", "tv"):
            self.assertIn("active assistant request", cli("--device", device, "notes", "list", ok=False))
            self.ask(device, device + " only")
        owner = cli("ask", "owner only")
        self.assertEqual([j["id"] for j in cli("requests", "--status", "queued")], [owner["id"]])
        self.assertEqual(cli("pending"), [])
        self.assertEqual(len(cli("--device", "pc", "requests")), 1)
        self.assertNotEqual(cli("--device", "pc", "requests")[0]["id"], owner["id"])
        # The TV pairs like the PC and room: its forced-command bridge fixes the identity, whatever the
        # client claims, and may reach the shared dictation worker like the room.
        tv = cli("--device", "tv", "requests")
        self.assertEqual([j["text"] for j in tv], ["tv only"])
        messages = [{"op":"requests", "device":"pc"}, {"op":"room_dictation", "action":"status", "device":"room"}]
        lines = subprocess.check_output([root / "target/release/st", "--device", "tv", "bridge"],
                                        input="".join(json.dumps(m)+"\n" for m in messages),
                                        env=env, text=True, timeout=5).splitlines()
        self.assertEqual([j["id"] for j in json.loads(lines[0])["result"]], [tv[0]["id"]])
        self.assertIn("configured", json.loads(lines[1])["result"])
        pc = subprocess.check_output([root / "target/release/st", "--device", "pc", "bridge"],
                                     input=json.dumps(messages[1])+"\n", env=env, text=True, timeout=5)
        self.assertIn("paired room or TV", json.loads(pc)["error"])

    def test_devices_cli_http_and_linked_note(self):
        self.stop()
        self.env["STAPP_PAPERLESS_URL"] = "https://docs.example/"
        self.start()
        env = dict(self.env, STAPP_SOCKET=str(self.data / "control.sock"), STAPP_DEVICE="owner")
        env.pop("STAPP_SSH", None)
        def cli(*args, input=None, ok=True):
            result = subprocess.run([root / "target/release/st", *args], env=env, input=input,
                                    capture_output=True, text=True, timeout=5)
            if ok:
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout)
            self.assertNotEqual(result.returncode, 0)
            return result.stderr
        nas = cli("devices", "add", "Synology DS925neo+", "--brand", "Synology", "--model", "DS925neo+",
                  "--category", "Network", "--shop", "Alza", "--bought", "2026-11-19",
                  "--body-file", "-", input="Bay 1: HAT3310-16T")
        self.assertEqual(nas["status"], "owned")
        self.assertEqual(nas["note"]["notebook"], "Devices")
        self.assertEqual(nas["note"]["tags"], ["devices"])
        self.assertIn("Bay 1: HAT3310-16T", nas["note"]["content_text"])
        linked = cli("devices", "docs", "add", str(nas["id"]), "77", "--title", "User guide", "--language", "en",
                     "--source-url", "https://vendor.example/guide.pdf")
        self.assertEqual(linked["documents"][0]["kind"], "manual")
        self.assertEqual(linked["documents"][0]["url"], "https://docs.example/documents/77/details")
        self.assertIn('href="https://docs.example/documents/77/details"', linked["note"]["content_html"])
        self.assertEqual(linked["version"], nas["version"] + 1)
        edited = cli("devices", "edit", str(nas["id"]), "--location", "Living room", "--warranty-until", "2028-11-19")
        self.assertEqual(edited["location"], "Living room")
        self.assertIn("changed", cli("devices", "edit", str(nas["id"]), "--version", str(nas["version"]),
                                     "--location", "Hall", ok=False))
        self.assertIn("YYYY-MM-DD", cli("devices", "edit", str(nas["id"]), "--bought", "19.11.2026", ok=False))
        self.assertEqual([d["id"] for d in cli("devices", "list", "--search", "synology living")["devices"]], [nas["id"]])
        # The device's note is a normal note: searchable and shown in its notebook.
        found = cli("notes", "list", "--notebook", "Devices", "--tag", "devices", "--search", "warranty")
        self.assertEqual([n["id"] for n in found], [nas["note_id"]])

        # Retries with the same key return the first result; the HTTP API sees the same data.
        create = {"op": "tools", "name": "save_device", "key": "device-create", "args": {"name": "Router", "category": "Network"}}
        first = rpc(create, "owner")
        self.assertEqual(rpc(create, "owner"), first)
        listed = json.loads(self.http("/api/devices?category=Network", "test-panel")[0])
        self.assertEqual(sorted(d["name"] for d in listed["devices"]), ["Router", "Synology DS925neo+"])
        self.assertEqual(listed["paperless_url"], "https://docs.example")
        req = urllib.request.Request(f"{self.url}/api/devices/{first['id']}", method="PATCH",
                                     data=json.dumps({"version": first["version"], "status": "sold"}).encode(),
                                     headers={"Authorization": "Bearer test-panel", "Content-Type": "application/json"})
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(json.loads(resp.read())["status"], "sold")
        with self.assertRaises(urllib.error.HTTPError) as stale:
            urllib.request.urlopen(req)
        self.assertEqual(stale.exception.code, 409)
        with self.assertRaises(urllib.error.HTTPError) as anonymous:
            urllib.request.urlopen(f"{self.url}/api/devices")
        self.assertEqual(anonymous.exception.code, 401)

        # Thumbnails: a local file from the CLI, raw bytes over HTTP, then removal.
        png = self.data / "router.png"
        png.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 32)
        thumbed = cli("devices", "thumbnail", str(nas["id"]), str(png))
        thumb_url = thumbed["thumbnail_url"]
        self.assertRegex(thumb_url, r"^/notes/api/attachments/[0-9a-f-]+$")
        image, headers = self.http(thumb_url.replace("/notes/api", "/api/notes"), "test-panel")
        self.assertTrue(image.startswith(b"\x89PNG"))
        self.assertEqual(headers["Content-Type"], "image/png")
        webp = b"RIFF\x10\0\0\0WEBPVP8 " + b"\0" * 8
        put = urllib.request.Request(f"{self.url}/api/devices/{nas['id']}/thumbnail?version={thumbed['version']}",
                                     method="PUT", data=webp,
                                     headers={"Authorization": "Bearer test-panel", "Content-Type": "image/webp"})
        with urllib.request.urlopen(put) as resp:
            replaced = json.loads(resp.read())
        self.assertNotEqual(replaced["thumbnail_url"], thumb_url)
        with self.assertRaises(urllib.error.HTTPError) as svg:
            urllib.request.urlopen(urllib.request.Request(
                f"{self.url}/api/devices/{nas['id']}/thumbnail", method="PUT", data=b"<svg onload=alert(1)/>",
                headers={"Authorization": "Bearer test-panel", "Content-Type": "image/svg+xml"}))
        self.assertEqual(svg.exception.code, 400)
        self.assertIsNone(cli("devices", "thumbnail", str(nas["id"]), "--clear")["thumbnail_url"])

        removed = cli("devices", "delete", str(first["id"]))
        self.assertTrue(removed["note_trashed"])
        self.assertEqual(cli("notes", "list", "--trashed")[0]["id"], first["note_id"])
        for device in ("pc", "room"):
            self.assertIn("active assistant request", cli("--device", device, "devices", "list", ok=False))

    def test_note_operation_receipts_survive_restart(self):
        create = {"op":"tools", "name":"save_note", "key":"note-create", "args":{"title":"Retry", "body":"Once"}}
        first = rpc(create, "owner")
        self.stop()
        self.start()
        self.assertEqual(rpc(create, "owner"), first)
        self.assertEqual(len(self.tool("list_notes")), 1)
        changed = dict(create, args={"title":"Different"})
        with self.assertRaisesRegex(ValueError, "Operation key already used"):
            rpc(changed, "owner")
        delete = {"op":"tools", "name":"delete_note", "key":"note-delete", "args":{"id":first["id"], "version":first["version"]}}
        self.assertEqual(rpc(delete, "owner"), rpc(delete, "owner"))
        self.assertEqual(self.tool("list_notes"), [])

    def test_arbitration_and_voice_answer(self):
        room, pc = str(uuid.uuid4()), str(uuid.uuid4())
        with concurrent.futures.ThreadPoolExecutor() as pool:
            slow = pool.submit(rpc, {"op": "wake", "id": room}, "room")
            self.assertTrue(rpc({"op": "wake", "id": pc}, "pc")["accepted"])
            self.assertFalse(slow.result()["accepted"])
        command = self.ask("pc", "remember milk", id=pc, wake=pc)
        rpc(command, "pc")
        job = rpc({"op": "claim_job"}, "owner")
        self.event(job, "question", "Which milk?")
        answer = str(uuid.uuid4())
        self.assertTrue(rpc({"op": "wake", "id": answer}, "pc")["accepted"])
        msg = self.ask("pc", "answer oat milk", id=answer, wake=answer)
        rpc(msg, "pc")
        self.assertEqual(self.event(job, "poll"), "oat milk")

    def test_faceplate_cli_switches_the_shared_display(self):
        def cli(*args, check=True):
            return subprocess.run(
                [root / "target/release/st", *args], env=self.env, check=check,
                capture_output=True, text=True, timeout=5,
            )

        self.assertEqual(cli("faceplate").stdout.splitlines(), ["  clock", "  gallery", "* home", "  robot"])
        self.assertEqual(cli("faceplate", "show", "robot").stdout.strip(), "robot")
        request = urllib.request.Request(self.url + "/api/events?selection_only=true",
                                         headers={"Authorization": "Bearer test-panel"})
        with urllib.request.urlopen(request, timeout=3) as response:
            data = next(line for line in response if line.startswith(b"data:"))
            self.assertEqual(json.loads(data[5:]), {"view": "robot", "spec": {"kind": "scene", "model": "robot"}})
        cli("faceplate", "show", "home")
        self.tool("save_view", name="work", spec={"kind": "dashboard", "widgets": ["tasks"]})
        self.assertEqual(json.loads(cli("faceplate", "list", "--json").stdout),
                         {"view": "home", "views": ["clock", "gallery", "home", "robot", "work"]})
        self.assertEqual(cli("faceplate", "switch", "work").stdout.strip(), "work")
        self.assertEqual(cli("faceplate", "current").stdout.strip(), "work")
        self.assertEqual(cli("faceplate", "next").stdout.strip(), "clock")
        self.assertEqual(json.loads(cli("faceplate", "--json", "prev").stdout), {"view": "work"})
        bad = cli("faceplate", "show", "missing", check=False)
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("Unknown view", bad.stderr)
        self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["view"], "work")
        with concurrent.futures.ThreadPoolExecutor(2) as pool:
            results = list(pool.map(lambda _: cli("faceplate", "next").stdout.strip(), range(2)))
        self.assertCountEqual(results, ["clock", "gallery"])
        self.assertEqual(json.loads(cli("show", "clock").stdout), {"view": "clock"})
        self.stop()
        self.start()
        self.assertEqual(json.loads(cli("faceplate", "current", "--json").stdout), {"view": "clock"})

    def test_robot_migration_preserves_existing_custom_view(self):
        self.stop()
        with sqlite3.connect(self.data / "stapp.sqlite") as db:
            db.execute("UPDATE views SET spec=? WHERE name='robot'", ('{"kind":"photo","asset":"robot"}',))
            db.execute("PRAGMA user_version=8")
        self.start()
        self.tool("show_view", name="robot")
        self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["spec"]["kind"], "photo")
        self.tool("show_view", name="robot-2")
        self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["spec"]["model"], "robot")
        with self.assertRaisesRegex(ValueError, "Built-in view"):
            self.tool("publish_app", name="robot-2", html="replacement")

    def test_gallery_migration_preserves_existing_custom_view(self):
        self.stop()
        with sqlite3.connect(self.data / "stapp.sqlite") as db:
            db.execute("UPDATE views SET spec=? WHERE name='gallery'", ('{"kind":"photo","asset":"gallery"}',))
            db.execute("PRAGMA user_version=14")
        self.start()
        for name, kind in [("gallery", "photo"), ("gallery-2", "gallery")]:
            self.tool("show_view", name=name)
            self.assertEqual(json.loads(self.http("/api/display", "test-panel")[0])["spec"]["kind"], kind)
        with self.assertRaisesRegex(ValueError, "Built-in view"):
            self.tool("publish_app", name="gallery-2", html="replacement")

    def test_records_views_and_frame(self):
        for kind in ("task", "event"):
            self.tool(
                "save_record",
                kind=kind,
                title=kind,
                starts="2026-11-18T08:00",
                zone="Europe/Prague",
            )
        self.assertEqual(len(self.tool("list_records")), 2)
        self.tool(
            "save_view",
            name="morning",
            spec={"kind": "dashboard", "widgets": ["calendar", "tasks"]},
        )
        self.tool(
            "publish_app", name="custom", html="<script>document.title='ST'</script>"
        )
        self.tool("show_view", name="custom")
        data, headers = self.http("/api/asset/app/custom", "test-panel")
        self.assertIn(b"document.title", data)
        self.assertIn("frame-ancestors 'self'", headers["Content-Security-Policy"])
        rpc(
            {
                "op": "import_photo",
                "name": "picture",
                "data": base64.b64encode(bytes.fromhex("ffd8ffe0")).decode(),
            },
            "pc",
        )
        self.tool("show_view", name="picture")
        self.assertEqual(
            self.http("/api/asset/photo/picture", "test-panel")[0],
            bytes.fromhex("ffd8ffe0"),
        )
        with self.assertRaises(urllib.error.HTTPError) as exc:
            self.http("/api/display")
        self.assertEqual(exc.exception.code, 401)
        exc.exception.close()
        self.assertEqual(self.http("/api/frame", "test-panel")[0], b"null")
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1MAAAAASUVORK5CYII="
        )
        self.http("/api/frame", "test-panel", png)
        self.assertEqual(
            json.loads(self.http("/api/frame", "test-panel")[0])["display"], "SCR-SM1"
        )

    def test_quick_note_retry_creates_one_note(self):
        payload = {"client_id": str(uuid.uuid4()), "title": "Supplies", "body": "Supplies\nPick up envelopes"}
        def create():
            req = urllib.request.Request(
                self.url + "/api/notes", data=json.dumps(payload).encode(),
                headers={"Authorization": "Bearer test-panel", "Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req) as response:
                return json.load(response)

        note = create()
        self.assertEqual(note["notebook_name"], "Inbox")
        self.assertEqual(note["content_md"], payload["body"])
        self.assertEqual(create()["id"], note["id"])
        self.assertEqual(json.loads(self.http("/api/notes/sidebar", "test-panel")[0])["counts"]["all"], 1)
        payload["client_id"] = str(uuid.uuid4())
        self.assertNotEqual(create()["id"], note["id"])

    def test_notes_http_api_and_attachments(self):
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/notes",
            data=json.dumps({
                "title": "Workshop Notes",
                "notebook": "Workshop",
                "content_html": "<p>Use <strong>PETG</strong> filament</p>",
                "tags": ["3d", "printer"],
            }).encode(),
            headers={"Authorization": "Bearer test-panel", "Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            self.assertEqual(resp.status, 201)
            created = json.loads(resp.read())
        note_id = created["id"]
        self.assertEqual(created["notebook_name"], "Workshop")
        self.assertEqual(created["tags"], ["3d", "printer"])

        sb = json.loads(self.http("/api/notes/sidebar", "test-panel")[0])
        self.assertEqual(sb["counts"]["all"], 1)
        self.assertEqual(sb["notebooks"][0]["name"], "Workshop")

        found = json.loads(self.http("/api/notes?q=PETG", "test-panel")[0])
        self.assertEqual(found["total"], 1)
        self.assertEqual(found["notes"][0]["id"], note_id)

        # Upload attachment via multipart
        boundary = "----st-test-boundary"
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF1MAAAAASUVORK5CYII="
        )
        mp_body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="pixel.png"\r\n'
            f"Content-Type: image/png\r\n\r\n"
        ).encode() + png + f"\r\n--{boundary}--\r\n".encode()
        up_req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/notes/{note_id}/attachments",
            data=mp_body,
            headers={
                "Authorization": "Bearer test-panel",
                "Content-Type": f"multipart/form-data; boundary={boundary}",
            },
            method="POST",
        )
        with urllib.request.urlopen(up_req) as resp:
            self.assertEqual(resp.status, 201)
            att = json.loads(resp.read())
        att_data, att_headers = self.http(f"/api/notes/attachments/{att['id']}", "test-panel")
        self.assertEqual(att_data, png)
        self.assertEqual(att_headers["Content-Type"], "image/png")
        self.assertEqual(att_headers["X-Content-Type-Options"], "nosniff")

    def test_worker_loss_and_new_project(self):
        project = rpc({"op": "create_project", "name": "demo"}, "pc")
        self.assertTrue(Path(project["path"]).is_dir())
        with self.assertRaises(ValueError):
            rpc({"op": "create_project", "name": "demo"}, "pc")
        task = self.ask("pc", "do the work", project="demo")
        job = rpc({"op": "claim_job"}, "owner")
        self.assertEqual(job["cwd"], project["path"])
        with sqlite3.connect(self.data / "stapp.sqlite") as db:
            db.execute("UPDATE jobs SET updated=unixepoch()-181")
        self.assertIsNone(rpc({"op": "claim_job"}, "owner"))
        self.assertEqual(
            rpc({"op": "status", "id": task["id"]}, "pc")["status"], "interrupted"
        )
        with self.assertRaises(ValueError):
            self.event(job, "completed", "late")

    def test_project_tool_retry(self):
        parent = self.ask("pc", "create project")
        job = rpc({"op": "claim_job"}, "owner")
        dispatch = {
            "op": "tools",
            "name": "start_project_task",
            "job": parent["id"],
            "claim": job["claim"],
            "key": "once",
            "args": {"project": "demo", "create": True, "text": "work"},
        }
        result = rpc(dispatch, "pc")
        self.assertEqual(result, rpc(dispatch, "pc"))
        self.assertEqual(rpc({"op": "claim_job"}, "owner")["id"], result["id"])
        self.assertIsNone(rpc({"op": "claim_job"}, "owner"))

    def test_mcp_handshake(self):
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
        ]
        output = subprocess.check_output(
            [sys.executable, str(root / "runtime/mcp.py")],
            input="".join(json.dumps(m) + "\n" for m in messages),
            text=True,
        )
        replies = [json.loads(line)["result"] for line in output.splitlines()]
        self.assertIn("tools", replies[0]["capabilities"])
        self.assertIn("save_record", [t["name"] for t in replies[1]["tools"]])


if __name__ == "__main__":
    unittest.main(verbosity=2)
