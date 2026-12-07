"""Real daemon/CLI with an isolated mock Immich server; no live libraries touched."""

import base64
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

import integration

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "runtime"))
from transport import rpc

ASSET = "550e8400-e29b-41d4-a716-446655440000"
JPEG = b"\xff\xd8\xfftest-preview"


class Photos(unittest.TestCase):
    start = integration.Daemon.start
    stop = integration.Daemon.stop
    http = integration.Daemon.http
    rpc = integration.Daemon.rpc
    tool = integration.Daemon.tool

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.data = Path(self.temp.name)
        self.requests = []
        self.response_code = 200
        self.missing = set()
        self.visibility = "timeline"
        self.albums = [{"id": ASSET, "albumName": "Holiday", "assetCount": 1}]
        self.gallery_assets = []
        self.gallery_cursor = None
        self.asset_albums = []
        test = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.handle_api()

            def do_POST(self):
                self.handle_api()

            def handle_api(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                test.requests.append((self.path, self.headers.get("x-api-key"), body))
                data = {
                    "/api/server/ping": {"res": "pong"},
                    "/api/server/version": {"major": 3, "minor": 4, "patch": 2},
                    "/api/users/me": {"name": "Test owner"},
                    "/api/albums": test.albums,
                    "/api/search/random": test.gallery_assets,
                    "/api/assets/" + ASSET: {"visibility": test.visibility, "type": "IMAGE"},
                }.get(self.path, {"assets": {"items": [{"id": ASSET, "originalFileName": "beach.jpg", "type": "IMAGE"}], "nextPage": "2", "total": 1}})
                if self.path == "/api/search/metadata" and "filter" in body:
                    data = {"assets": {"items": test.gallery_assets, "nextCursor": test.gallery_cursor}}
                if self.path.startswith("/api/albums?assetId="):
                    data = test.asset_albums
                self.send_response(404 if self.path in test.missing else test.response_code)
                if test.response_code == 302:
                    self.send_header("Location", test.api + "/do-not-follow")
                self.end_headers()
                self.wfile.write(JPEG if "thumbnail?" in self.path else json.dumps(data).encode())

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        self.api = f"http://127.0.0.1:{server.server_port}"
        config = self.data / "photos.json"
        config.write_text(json.dumps({"api_url": self.api + "/api", "url": "https://photos.example", "api_key": "private-test-key"}))
        config.chmod(0o600)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.enterContext(patch.dict(os.environ, STAPP_DATA=str(self.data), STAPP_SOCKET=str(self.data / "control.sock")))
        os.environ.pop("STAPP_SSH", None)
        self.env = dict(os.environ, STAPP_PORT=str(self.port),
                        STAPP_WEB=str(root / "apps/kiosk/dist"), STAPP_PANEL_KEY="test-panel",
                        STAPP_PHOTOS_SCRIPT=str(root / "runtime/photos.py"), STAPP_PHOTOS_CONFIG=str(config))
        self.env.pop("STAPP_PLANNER_SOCKET", None)
        self.start()

    def test_cli_status_and_search_never_return_key(self):
        result = subprocess.check_output([root / "target/release/stctl", "photos", "status"], env=self.env, text=True)
        self.assertTrue(json.loads(result)["library_connected"])
        self.assertNotIn("private-test-key", result)
        found = self.tool("photos_search", query="beach", semantic=True, limit=4)
        self.assertEqual(found["items"][0]["url"], "https://photos.example/photos/" + ASSET)
        self.assertEqual(self.requests[-1][0], "/api/search/smart")
        self.assertEqual(self.requests[-1][2]["visibility"], "timeline")
        self.tool("photos_search", query="beach.jpg")
        self.assertEqual(self.requests[-1][2]["originalFileName"], "beach.jpg")
        self.assertEqual(self.requests[-1][1], "private-test-key")

    def test_unbound_remote_device_cannot_read_owner_photos(self):
        for device in ["pc", "room"]:
            with self.assertRaisesRegex(Exception, "active assistant request"):
                rpc({"op": "tools", "name": "photos_recent", "args": {}}, device)
        with self.assertRaisesRegex(Exception, "Unbound tool"):
            rpc({"op": "tools", "name": "photos_recent", "args": {}, "job": "fake", "key": "x", "claim": "fake"}, "owner")
        self.assertEqual(self.requests, [])

    def test_show_caches_only_preview_and_requires_authenticated_panel(self):
        result = self.tool("photos_show", id=ASSET)
        self.assertEqual(result["view"], "immich-" + ASSET)
        path = "/api/asset/photo/immich-" + ASSET
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.http(path)
        error.exception.close()
        self.assertEqual(self.http(path, "test-panel")[0], JPEG)
        state = json.loads(self.http("/api/display", "test-panel")[0])
        self.assertEqual(state["view"], "immich-" + ASSET)

    def test_hidden_photo_and_invalid_input_do_not_change_panel(self):
        self.visibility = "locked"
        with self.assertRaisesRegex(Exception, "cannot be shown"):
            self.tool("photos_show", id=ASSET)
        self.assertEqual(len(self.requests), 1)
        for args in [{"limit": 101}, {"page": 0}]:
            with self.assertRaisesRegex(Exception, "limit must"):
                self.tool("photos_recent", **args)
        with self.assertRaises(Exception):
            self.tool("photos_show", id="../../secrets")
        self.assertFalse((self.data / "photos").exists())

    def test_gallery_serves_only_album_previews_and_skips_current_photo(self):
        path = "/api/asset/gallery/next"
        with self.assertRaises(urllib.error.HTTPError) as denied:
            self.http(path)
        with denied.exception as response:
            self.assertEqual(response.status, 401)
        self.assertEqual(self.requests, [])
        self.assertIsNone(json.loads(self.http(path, "test-panel")[0]))
        self.assertEqual([r[0] for r in self.requests], ["/api/albums"])

        album_id = "550e8400-e29b-41d4-a716-446655440001"
        other = "550e8400-e29b-41d4-a716-446655440002"
        self.albums.append({"id": album_id, "albumName": "Faceplate"})
        self.asset_albums = [{"id": album_id}]
        first = {"id": ASSET, "type": "IMAGE", "visibility": "timeline"}
        self.gallery_assets = [first, dict(first, id=other, visibility="archive")]
        body, headers = self.http(path + "?previous=" + ASSET, "test-panel")
        self.assertIn("no-store", headers["Cache-Control"])
        self.assertEqual(json.loads(body), {"id": other, "data": base64.b64encode(JPEG).decode()})
        self.assertEqual(self.requests[-3], ("/api/search/random", "private-test-key", {
            "size": 2, "filter": {"albumIds": {"any": [album_id]}, "type": {"eq": "IMAGE"},
                                  "visibility": {"in": ["timeline", "archive"]}, "trashedAt": {"eq": None}}}))
        self.assertEqual(self.requests[-1][0], f"/api/assets/{other}/thumbnail?size=preview")
        self.asset_albums = []
        self.assertIsNone(json.loads(self.http(path, "test-panel")[0]))
        self.assertEqual(self.requests[-1][0], "/api/albums?assetId=" + other)
        self.gallery_assets = [first]
        self.assertIsNone(json.loads(self.http(path + "?previous=" + ASSET, "test-panel")[0]))
        self.asset_albums = [{"id": album_id}]
        self.assertEqual(json.loads(self.http(path + "?previous=" + ASSET, "test-panel")[0]), {"id": ASSET})
        self.assertEqual(self.requests[-1][0], "/api/albums?assetId=" + ASSET)
        for ineligible in [[], [dict(first, type="VIDEO")], [dict(first, visibility="locked")], [dict(first, isTrashed=True)]]:
            self.gallery_assets = ineligible
            self.assertIsNone(json.loads(self.http(path, "test-panel")[0]))
            self.assertEqual(self.requests[-1][0], "/api/search/random")
        self.assertFalse((self.data / "photos").exists())

    def test_gallery_picker_and_pins_stay_in_the_dedicated_album(self):
        page = "/api/asset/gallery/photos?cursor=test-token"
        pin = "/api/asset/gallery/photo/" + ASSET
        album_id = "550e8400-e29b-41d4-a716-446655440001"
        asset = {"id": ASSET, "type": "IMAGE", "visibility": "archive", "originalFileName": "fixture.jpg"}
        self.albums.append({"id": album_id, "albumName": "Faceplate"})
        self.gallery_assets = [asset, dict(asset, visibility="locked"), dict(asset, isTrashed=True), dict(asset, type="VIDEO")]
        self.gallery_cursor = "another-page"
        for path in (page, pin):
            with self.assertRaises(urllib.error.HTTPError) as denied:
                self.http(path)
            denied.exception.close()
        self.assertFalse(self.requests)
        self.assertEqual(json.loads(self.http(page, "test-panel")[0])["items"], [])
        self.assertIsNone(json.loads(self.http(pin, "test-panel")[0]))
        self.assertFalse(any("thumbnail?" in path for path, _, _ in self.requests))
        self.asset_albums = [{"id": album_id}]
        result = json.loads(self.http(page, "test-panel")[0])
        self.assertEqual(result, {"items": [{"id": ASSET, "name": "fixture.jpg", "data": base64.b64encode(JPEG).decode()}],
                                  "nextCursor": "another-page"})
        query = next(body for path, _, body in self.requests if path == "/api/search/metadata")
        self.assertEqual(query["filter"]["albumIds"], {"any": [album_id]})
        self.assertEqual(query["cursor"], "test-token")
        self.assertEqual(json.loads(self.http(pin, "test-panel")[0])["id"], ASSET)
        self.assertEqual(json.loads(self.http(pin + "?cached=1", "test-panel")[0]), {"id": ASSET})
        self.assertNotIn("thumbnail", self.requests[-1][0])
        self.visibility = "hidden"
        self.assertIsNone(json.loads(self.http(pin + "?cached=1", "test-panel")[0]))
        self.visibility = "timeline"
        self.missing.add("/api/assets/" + ASSET)
        self.assertIsNone(json.loads(self.http(pin + "?cached=1", "test-panel")[0]))

    def test_redirects_and_upstream_errors_are_bounded_and_sanitized(self):
        for code in [302, 401, 503]:
            self.response_code = code
            with self.assertRaisesRegex(Exception, f"HTTP {code}") as error:
                self.tool("photos_albums")
            self.assertNotIn("private-test-key", str(error.exception))
        self.assertEqual(len(self.requests), 3)


class Storage(unittest.TestCase):
    def test_missing_or_wrong_mount_refuses_start(self):
        spec = importlib.util.spec_from_file_location("immich_manage", root / "deploy/immich/manage.py")
        manager = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(manager)
        config = {"mount": "/nas", "source": "//nas/photos", "library": "/nas/immich"}
        for mount in [{"fstype": "ext4", "source": "/dev/disk"}, {"fstype": "cifs", "source": "//other/share"}]:
            with patch.object(manager, "filesystem", return_value=mount):
                with self.assertRaisesRegex(RuntimeError, "refusing local fallback"):
                    manager.check_storage(config)


if __name__ == "__main__":
    unittest.main()
