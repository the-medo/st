"""The TV's floor lamp: lamp.py against a fake device dashboard, and the daemon's `lamp` op."""

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import importlib.util

import integration

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("stapp_lamp", root / "runtime/lamp.py")
lamp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lamp)

TOP, MIDDLE, BOTTOM = "light-top", "light-middle", "light-bottom"


class FakeDashboard:
    """The sm-manager gateway's /api/device-dashboard, with bulbs that switch when told."""

    def __init__(self, test):
        self.order = [TOP, MIDDLE, BOTTOM]
        self.lights = {
            TOP: {"name": "Top", "status": "off", "available": True},
            MIDDLE: {"name": "Middle", "status": "on", "available": True},
            BOTTOM: {"name": "Bottom", "status": "off", "available": True},
        }
        self.posts = []
        self.credentials = []
        self.refuse = None
        self.lag_reads = 0
        dashboard = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                dashboard.credentials.append(self.headers.get("X-ST-Local"))
                if self.path != "/api/device-dashboard":
                    return self.reply(404, {"error": "Not found"})
                # Only reads after a command lag behind it, as a slow WiZ report would.
                if dashboard.lag_reads and dashboard.stale is not None:
                    dashboard.lag_reads -= 1
                    snapshot = dashboard.snapshot(stale=True)
                else:
                    snapshot = dashboard.snapshot()
                self.reply(200, snapshot)

            def do_POST(self):
                dashboard.credentials.append(self.headers.get("X-ST-Local"))
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
                dashboard.posts.append((body, self.headers.get("X-ST-Device-Control"), self.headers.get("Content-Type")))
                if dashboard.refuse:
                    return self.reply(*dashboard.refuse)
                dashboard.stale = {i: dict(light) for i, light in dashboard.lights.items()}
                dashboard.lights[body["device"]]["status"] = "on" if body["value"] else "off"
                self.reply(200, {"accepted": True})

        self.stale = None
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        test.addCleanup(self.server.server_close)
        test.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}/api/device-dashboard"

    def snapshot(self, stale=False):
        lights = self.stale if stale and self.stale else self.lights
        devices = [{"id": i, "kind": "light", "controls": [], "readings": [], **light} for i, light in lights.items()]
        devices.append({"id": "washer", "kind": "washer", "name": "Washer", "status": "on", "available": True})
        return {"devices": devices, "floorLamp": {"bulbs": self.order, "arranged": True}}


class Adapter(unittest.TestCase):
    def setUp(self):
        self.dashboard = FakeDashboard(self)
        # Never the real ~/.config: a test must not read the host's credentials.
        self.config = tempfile.TemporaryDirectory()
        self.addCleanup(self.config.cleanup)
        self.env = {"STAPP_DEVICE_DASHBOARD_URL": self.dashboard.url, "XDG_CONFIG_HOME": self.config.name}
        self.sleeps = []

    def credential(self, port):
        folder = Path(self.config.name, "sm-manager", "v2")
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "assistant.json").write_text(json.dumps({"port": port, "token": "k" * 48}))

    def test_the_assistant_credential_goes_with_every_request(self):
        self.credential(self.dashboard.server.server_port)
        self.handle({"on": True, "bulb": TOP})
        self.assertTrue(self.dashboard.credentials)
        self.assertEqual({"k" * 48}, set(self.dashboard.credentials))

    def test_a_credential_for_another_port_is_not_sent(self):
        self.credential(self.dashboard.server.server_port + 1)
        self.handle({})
        self.assertEqual([None], self.dashboard.credentials)

    def handle(self, message):
        return lamp.handle(message, env=self.env, sleep=self.sleeps.append)

    def test_status_lists_the_bulbs_top_to_bottom(self):
        self.dashboard.lights[BOTTOM]["available"] = False
        self.dashboard.lights[BOTTOM]["status"] = "on"
        self.assertEqual(self.handle({}), {"bulbs": [
            {"id": TOP, "name": "Top", "on": False, "available": True},
            {"id": MIDDLE, "name": "Middle", "on": True, "available": True},
            {"id": BOTTOM, "name": "Bottom", "on": False, "available": False},
        ]})
        self.assertEqual(self.dashboard.posts, [])

    def test_a_bulb_missing_from_the_dashboard_is_unavailable(self):
        del self.dashboard.lights[MIDDLE]
        self.assertEqual(self.handle({})["bulbs"][1], {"id": MIDDLE, "name": "", "on": False, "available": False})

    def test_an_unarranged_lamp_asks_for_setup(self):
        for order in [[TOP, MIDDLE], [TOP, TOP, BOTTOM], None]:
            self.dashboard.order = order
            self.assertEqual(self.handle({}), {"bulbs": [], "problem": lamp.UNARRANGED})
            self.assertEqual(self.handle({"on": True}), {"bulbs": [], "problem": lamp.UNARRANGED})
        self.assertEqual(self.dashboard.posts, [])

    def test_one_bulb_switches_and_is_confirmed(self):
        result = self.handle({"bulb": TOP, "on": True})
        self.assertEqual(self.dashboard.posts, [({"device": TOP, "control": "power", "value": True}, "1", "application/json")])
        self.assertEqual([b["on"] for b in result["bulbs"]], [True, True, False])
        self.assertNotIn("problem", result)

    def test_all_bulbs_switch_skipping_those_already_there(self):
        result = self.handle({"on": True})
        self.assertEqual([p[0]["device"] for p in self.dashboard.posts], [TOP, BOTTOM])
        self.assertEqual([b["on"] for b in result["bulbs"]], [True, True, True])
        self.dashboard.posts.clear()
        result = self.handle({"on": False})
        self.assertEqual([p[0]["value"] for p in self.dashboard.posts], [False, False, False])
        self.assertEqual([b["on"] for b in result["bulbs"]], [False, False, False])

    def test_a_late_report_is_read_again(self):
        self.dashboard.lag_reads = 1
        result = self.handle({"bulb": BOTTOM, "on": True})
        self.assertEqual(len(self.sleeps), 2)
        self.assertTrue(result["bulbs"][2]["on"])
        self.assertNotIn("problem", result)

    def test_an_unconfirmed_command_says_so(self):
        self.dashboard.lag_reads = 10
        result = self.handle({"bulb": BOTTOM, "on": True})
        self.assertEqual(len(self.sleeps), len(lamp.CONFIRM_DELAYS_S))
        self.assertIn("hasn't confirmed", result["problem"])

    def test_a_refused_command_explains_itself(self):
        self.dashboard.refuse = (409, {"error": "Device is unavailable."})
        result = self.handle({"bulb": TOP, "on": True})
        self.assertEqual(result["problem"], "Device is unavailable.")
        self.assertFalse(result["bulbs"][0]["on"])

    def test_unavailable_bulbs_are_skipped_and_reported(self):
        self.dashboard.lights[TOP]["available"] = False
        result = self.handle({"on": True})
        self.assertEqual([p[0]["device"] for p in self.dashboard.posts], [BOTTOM])
        self.assertEqual(result["problem"], "Some bulbs are unavailable.")
        self.assertEqual(self.handle({"bulb": TOP, "on": True})["problem"], "This bulb is unavailable.")

    def test_only_the_lamps_own_bulbs_can_be_switched(self):
        for bulb in ["washer", "light-elsewhere", 7, ""]:
            with self.assertRaisesRegex(ValueError, "isn't part of the floor lamp"):
                self.handle({"bulb": bulb, "on": True})
        with self.assertRaisesRegex(ValueError, "true or false"):
            self.handle({"bulb": TOP, "on": "yes"})
        self.assertEqual(self.dashboard.posts, [])

    def test_only_a_loopback_http_dashboard_is_used(self):
        with self.assertRaisesRegex(ValueError, "isn't configured"):
            lamp.dashboard_url({})
        for url in ["https://127.0.0.1:8790/api/device-dashboard", "http://192.168.0.10:8790/api/device-dashboard",
                    "http://example.com:8790/", "http://127.0.0.1/api/device-dashboard",
                    "http://user:pw@127.0.0.1:8790/", "http://127.0.0.1:8790/?x=1", "http://127.0.0.1:port/"]:
            with self.assertRaises(ValueError, msg=url):
                lamp.dashboard_url({"STAPP_DEVICE_DASHBOARD_URL": url})
        for url in ["http://127.0.0.1:8790/api/device-dashboard", "http://localhost:8790/api/device-dashboard"]:
            self.assertEqual(lamp.dashboard_url({"STAPP_DEVICE_DASHBOARD_URL": url}), url)

    def test_an_unreachable_dashboard_is_an_error(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        with self.assertRaisesRegex(ValueError, "Could not reach the device dashboard"):
            lamp.handle({}, env={"STAPP_DEVICE_DASHBOARD_URL": f"http://127.0.0.1:{port}/api/device-dashboard"})

    def test_the_script_speaks_json_on_stdin_and_stdout(self):
        run = subprocess.run([sys.executable, root / "runtime/lamp.py"], input=b'{"bulb":"light-top","on":true}',
                             capture_output=True, env=dict(os.environ, **self.env), timeout=20)
        reply = json.loads(run.stdout)
        self.assertTrue(reply["result"]["bulbs"][0]["on"])
        run = subprocess.run([sys.executable, root / "runtime/lamp.py"], input=b"{}", capture_output=True,
                             env={k: v for k, v in os.environ.items() if k != "STAPP_DEVICE_DASHBOARD_URL"}, timeout=20)
        self.assertEqual(json.loads(run.stdout), {"error": lamp.NOT_CONFIGURED})


class Op(unittest.TestCase):
    """The `lamp` op through the real daemon, as the TV's bridge sends it."""

    start = integration.Daemon.start
    stop = integration.Daemon.stop
    rpc = integration.Daemon.rpc

    def setUp(self):
        self.dashboard = FakeDashboard(self)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.enterContext(patch.dict(os.environ, STAPP_DATA=str(self.data), STAPP_SOCKET=str(self.data / "control.sock")))
        os.environ.pop("STAPP_SSH", None)
        self.env = dict(os.environ, STAPP_PORT=str(self.port), STAPP_WEB=str(root / "apps/kiosk/dist"),
                        STAPP_PANEL_KEY="test-panel", STAPP_LAMP_SCRIPT=str(root / "runtime/lamp.py"),
                        STAPP_DEVICE_DASHBOARD_URL=self.dashboard.url, XDG_RUNTIME_DIR=str(self.data))
        self.env.pop("STAPP_PLANNER_SOCKET", None)
        self.start()

    def test_the_tv_reads_and_switches_the_lamp(self):
        bulbs = self.rpc({"op": "lamp"}, "tv")["bulbs"]
        self.assertEqual([b["id"] for b in bulbs], [TOP, MIDDLE, BOTTOM])
        result = self.rpc({"op": "lamp", "bulb": MIDDLE, "on": False}, "tv")
        self.assertEqual([b["on"] for b in result["bulbs"]], [False, False, False])
        self.assertEqual(self.dashboard.posts[-1][0], {"device": MIDDLE, "control": "power", "value": False})
        self.assertEqual(self.rpc({"op": "lamp"}, "owner")["bulbs"][1]["on"], False)

    def test_other_devices_cannot_use_the_lamp(self):
        for device in ["room", "pc", "phone"]:
            with self.assertRaisesRegex(ValueError, "living-room TV"):
                self.rpc({"op": "lamp", "on": True}, device)
        self.assertEqual(self.dashboard.posts, [])

    def test_malformed_requests_are_refused_before_the_adapter(self):
        with self.assertRaisesRegex(ValueError, "on or off"):
            self.rpc({"op": "lamp", "bulb": TOP}, "tv")
        with self.assertRaisesRegex(ValueError, "true or false"):
            self.rpc({"op": "lamp", "on": 1}, "tv")
        self.assertEqual(self.dashboard.posts, [])


if __name__ == "__main__":
    unittest.main()
