"""Property lifecycle against isolated editable files and a disposable renderer/agent."""

import importlib.util
import json
import os
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from itertools import pairwise
from pathlib import Path
from unittest.mock import patch

runtime = Path(__file__).resolve().parents[1] / "runtime"
sys.path.insert(0, str(runtime))
spec = importlib.util.spec_from_file_location(
    "droid_service", runtime / "droid_property.py"
)
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)


def fixture():
    rooms = []
    for index, key in enumerate(
        ["greenhouse", "patio", "reading", "kitchen", "workroom", "charging"]
    ):
        rooms.append(
            dict(
                id=key,
                kind=key,
                name=key,
                row=0,
                col=index,
                **{k: "#cba012" for k in ("ink", "paper", "wall", "floor")},
            )
        )
    return {
        "version": 1,
        "rooms": rooms,
        "doors": [[a["id"], b["id"]] for a, b in pairwise(rooms)],
    }


class ObjectManifest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name)
        self.manifest = fixture()
        self.window = {
            "id": "window",
            "name": "Workbench window",
            "room": "workroom",
            "states": ["closed", "open"],
            "initial": "closed",
        }
        self.grip = {
            "position": [0.2, 1, -1.3],
            "yaw": 0,
            "station": {"x": 0, "z": -0.5, "yaw": 0},
        }
        self.can = {
            "id": "can",
            "name": "Watering can",
            "home": {"room": "greenhouse", **self.grip},
            "states": ["full", "empty"],
            "placements": {"table": {"room": "patio", **self.grip}},
            "parts": [
                {
                    "shape": "box",
                    "position": [0, 0, 0],
                    "size": [0.4, 0.4, 0.3],
                    "color": "#446677",
                }
            ],
        }
        self.manifest.update(fixtures=[self.window], possessions=[self.can])
        self.manifest["houseEvents"] = [
            {"id": "morning-air", "at": "07:00", "object": "window", "state": "open"},
            {
                "id": "evening-tool",
                "at": "23:59",
                "object": "can",
                "state": "empty",
                "placement": "table",
            },
            {"id": "return-tool", "at": "00:00", "object": "can", "placement": "home"},
        ]

    def load(self):
        service.write(self.source / "property.json", self.manifest)
        return service.load_manifest(self.source)

    def test_definitions_and_combined_events(self):
        from droid_objects import object_catalog

        actual = self.load()
        self.assertEqual(self.manifest, actual)
        self.assertEqual(
            object_catalog(actual),
            {
                "window": {**self.window, "kind": "fixture", "placements": []},
                "can": {
                    "id": "can",
                    "name": "Watering can",
                    "room": "greenhouse",
                    "kind": "possession",
                    "states": ["full", "empty"],
                    "initial": "full",
                    "placements": [
                        {"id": "home", "room": "greenhouse"},
                        {"id": "table", "room": "patio"},
                    ],
                },
            },
        )

    def test_existing_property_and_stateless_props(self):
        from droid_objects import object_catalog

        self.assertEqual({}, object_catalog(fixture()))
        for key in ("fixtures", "houseEvents"):
            del self.manifest[key]
        for key in ("states", "placements"):
            del self.can[key]
        self.assertEqual(
            object_catalog(self.load())["can"],
            {
                "id": "can",
                "name": "Watering can",
                "room": "greenhouse",
                "kind": "possession",
                "states": [],
                "placements": [{"id": "home", "room": "greenhouse"}],
            },
        )

    def test_rejects_bad_object_and_placement_definitions(self):
        for changes, error in [
            ({"id": "window"}, "duplicate object id"),
            ({"id": "with/slash"}, "object id"),
            ({"id": "constructor"}, "object id"),
            ({"states": ["full", "full"]}, "duplicate state"),
            ({"states": ["full", ["empty"]]}, "Invalid or duplicate state"),
            ({"initial": "half-full"}, "initial state"),
            ({"placements": ["table"]}, "Named placements"),
            ({"placements": {"home": self.can["home"]}}, "reserved placement"),
            (
                {"placements": {"table": {"room": "absent", **self.grip}}},
                "Unknown room",
            ),
            (
                {"placements": {"table": {"room": "patio", **self.grip, "yaw": True}}},
                "placement grip",
            ),
            (
                {"placements": {"table": {"room": "patio", **self.grip, "stage": 0}}},
                "placement stage",
            ),
            (
                {
                    "placements": {
                        "table": {
                            "room": "patio",
                            **self.grip,
                            "station": {"x": 5, "z": 0, "yaw": 0},
                        }
                    }
                },
                "possession station",
            ),
        ]:
            with (
                self.subTest(changes=changes),
                patch.dict(self.can, changes),
                self.assertRaisesRegex(ValueError, error),
            ):
                self.load()

    def test_rejects_invalid_daily_events(self):
        normal = self.manifest["houseEvents"][0]
        for change, error in [
            ({"id": "evening-tool"}, "duplicate house event id"),
            ({"at": "7:00"}, "HH:MM"),
            ({"at": "24:00"}, "HH:MM"),
            ({"at": "07:60"}, "HH:MM"),
            ({"object": "missing"}, "Unknown object"),
            ({"state": "jammed"}, "Unknown state"),
            ({"placement": "home"}, "Unknown placement"),
            (
                {"object": "can", "state": "full", "placement": "roof"},
                "Unknown placement",
            ),
        ]:
            with (
                self.subTest(change=change),
                patch.dict(normal, change),
                self.assertRaisesRegex(ValueError, error),
            ):
                self.load()
        normal.pop("state")
        with self.assertRaisesRegex(ValueError, "Set a state or placement"):
            self.load()


class Lifecycle(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        env = patch.dict(
            os.environ,
            STAPP_DROID_CONFIG=str(base / "cfg"),
            STAPP_DROID_REPO=str(base),
            STAPP_WEB=str(base / "www"),
            STAPP_DROID_BUILD=str(base / "render"),
        )
        env.start()
        self.addCleanup(env.stop)
        self.p = service.Property()
        self.src = self.p.src
        self.src.mkdir()
        (self.src / "property.json").write_text(json.dumps(fixture()))
        build = self.p.builder
        build.write_text(
            '#!/bin/sh\nset -eu\nmkdir -p "$2"\nhead -c 200 "$1/property.json" > "$2/index.html"\n'
        )
        build.chmod(0o700)
        self.original = self.p.rpc({"op": "publish"})["revision"]
        self.p.steering_window = 0
        self.p.propose = lambda job, work: "I’ll put a potting bench inside my shed."
        self.p.run_agent = self.design

    def test_delivery_queue_retries_and_persistence(self):
        manifest = fixture()
        manifest["rooms"].append(dict(manifest["rooms"][-1],id="front-yard",kind="garden",col=6))
        manifest["doors"].append(["front-yard","charging"])
        manifest["deliveryItems"] = {"enamel-kettle":"Enamel kettle"}
        service.write(self.src / "property.json", manifest)
        self.p.rpc({"op":"publish"})
        import uuid
        def order():
            return {"op":"order","id":str(uuid.uuid4()),"item":"kettle"}
        request = order()
        with ThreadPoolExecutor(2) as pool:
            first, retry = pool.map(self.p.rpc, [request, request])
        self.assertEqual(first, retry)
        self.assertEqual(first["arrivesAt"] - first["startedAt"],60)
        second = service.Property().rpc(order())
        self.assertGreaterEqual(second["startedAt"],first["clearAt"])
        self.assertEqual(len(self.p.rpc({"op":"catalogue"})["orders"]),2)
        with self.assertRaises(ValueError):
            self.p.rpc(dict(order(),item="unknown"))
        self.assertEqual(len(service.read(self.p.public / "state.json")["deliveries"]),2)

    def design(self, job, draft):
        prop = fixture()
        room = dict(
            prop["rooms"][-1],
            id="shed",
            kind="extension",
            name="Tool shed",
            col=6,
            parts=[
                {
                    "shape": "box",
                    "stage": 0,
                    "position": [1, 1, 1],
                    "size": [1, 1, 1],
                    "color": "#123456",
                }
            ],
            purpose={
                "activity": "using",
                "label": "Fetching a tool",
                "x": 0,
                "z": 0,
                "yaw": 0,
            },
            stages=[{"label": "Roof", "seconds": 3}],
        )
        prop["rooms"].append(room)
        prop["doors"].append(["shed", "charging"])
        service.write(draft / "property.json", prop)
        service.write(
            draft / "build.json", {"target": "shed", "summary": "A little tool shed."}
        )

    def test_agent_restart_preview_and_undo(self):
        job = self.p.query({"prompt": "Build a shed"})
        self.assertEqual(self.p.query({"prompt": "Build a shed", "id": job["id"]}), job)
        self.p.tick()
        state = service.read(self.p.public / "state.json")
        self.assertEqual(state["rooms"][-1], "shed")
        self.assertEqual(state["job"]["phase"], "building")
        self.assertNotIn("prompt", state["job"])
        self.assertTrue((self.src / "build.json").is_file())
        preview = self.p.rpc({"op": "preview", "id": job["id"]})
        self.assertIn("draft=", preview["url"])
        self.assertEqual(
            self.p.rpc({"op": "status", "id": job["id"]})["status"], "building"
        )
        later = service.Property()
        with patch.object(
            service.time, "time", return_value=state["job"]["clearAt"] + 1
        ):
            later.tick()
        self.assertEqual(later.rpc({"op": "status"})["status"], "completed")
        self.assertIsNone(service.read(self.p.public / "state.json")["job"])
        self.assertEqual(later.rpc({"op": "undo"})["revision"], self.original)
        self.assertFalse((self.src / "build.json").exists())
        self.assertEqual(service.read(self.src / "property.json"), fixture())

    def test_failed_or_concurrent_edits_keep_live_revision(self):
        job = self.p.query({"prompt": "Build a shed"})

        def concurrent(job, draft):
            self.design(job, draft)
            (self.src / "my-edit.txt").write_text("keep this")

        self.p.run_agent = concurrent
        self.p.tick()
        self.assertEqual(self.p.rpc({"op": "status"})["status"], "failed")
        self.assertEqual(
            service.read(self.p.public / "state.json")["revision"], self.original
        )
        self.assertEqual((self.src / "my-edit.txt").read_text(), "keep this")
        self.assertTrue(self.p.rpc({"op": "preview", "id": job["id"]})["revision"])
        with self.assertRaisesRegex(ValueError, "newer changes"):
            self.p.rpc({"op": "publish", "id": job["id"]})

    def test_steer_during_render_revises_draft_and_replay_survives_undo(self):
        j = self.p.rpc({"op": "query", "prompt": "Build a shed", "device": "room"})
        steer = {
            "op": "steer",
            "prompt": "Add a skylight",
            "device": "room",
            "request_key": "voice/room/2",
        }
        self.p.rpc(dict(steer, prompt="Use cedar", request_key="voice/room/1"))
        with self.assertRaisesRegex(ValueError, "No queued or designing"):
            self.p.rpc(dict(steer, device="pc"))
        seen = []

        def author(job, draft):
            self.design(job, draft)
            self.assertEqual(
                self.p.rpc({"op": "status", "id": j["id"]})["proposal"], job["proposal"]
            )
            seen.append([e["text"] for e in job["steering"]])
            (draft / "directions.txt").write_text("\n".join(seen[-1]))

        prepare = self.p.prepare

        def validate(tree):
            release = prepare(tree)
            self.p.rpc(steer)
            return release

        self.p.run_agent = author
        self.p.prepare = validate
        self.p.tick()
        self.assertEqual(seen, [["Use cedar"], ["Use cedar", "Add a skylight"]])
        self.assertIn("Add a skylight", (self.src / "directions.txt").read_text())
        self.assertEqual(self.p.rpc(steer)["status"], "building")
        with self.assertRaisesRegex(ValueError, "No queued or designing"):
            self.p.rpc(dict(steer, request_key="late"))
        self.p.undo()
        public = (self.p.public / "state.json").read_bytes()
        descriptor = self.p.public / "replays" / (j["id"] + ".json")
        descriptor.unlink()  # Upgrading a household with archived builds backfills on demand.
        replay = self.p.rpc({"op": "replay", "device": "room"})
        self.assertEqual(self.p.rpc({"op": "replay", "device": "pc"}), replay)
        self.assertTrue(replay["url"].endswith("&replay=" + j["id"]))
        self.assertEqual(service.read(descriptor)["revision"], replay["revision"])
        self.assertEqual(service.read(descriptor)["baseRevision"], self.original)
        self.assertNotIn("prompt", service.read(descriptor)["job"])
        self.assertEqual(public, (self.p.public / "state.json").read_bytes())
        with self.assertRaisesRegex(ValueError, "Unknown droid job"):
            self.p.rpc({"op": "replay", "device": "pc", "id": j["id"]})

    def test_rehearsal_failure_gets_one_repair_pass(self):
        self.p.query({"prompt": "Build a shed"})
        attempts = []

        def author(job, draft):
            attempts.append(job["repair"])
            self.design(job, draft)
            if not job["repair"]:
                (draft / "build.json").unlink()

        self.p.run_agent = author
        self.p.tick()
        self.assertEqual(self.p.rpc({"op": "status"})["status"], "building")
        self.assertEqual(len(attempts), 2)
        self.assertIn("build.json", attempts[1])

    def test_invalid_layout_and_render_errors_keep_working_release(self):
        data = fixture()
        data["doors"].pop()
        service.write(self.src / "property.json", data)
        with self.assertRaisesRegex(ValueError, "walking route"):
            self.p.rpc({"op": "publish"})
        service.write(self.src / "property.json", fixture())
        self.p.builder.write_text("#!/bin/sh\nexit 3\n")
        with self.assertRaisesRegex(ValueError, "render check failed"):
            self.p.rpc({"op": "publish"})
        self.assertEqual(
            service.read(self.p.public / "state.json")["revision"], self.original
        )

    def test_unpublished_edits_survive_undo(self):
        (self.src / "addition.txt").write_text("one")
        second = self.p.rpc({"op": "publish"})
        (self.src / "addition.txt").write_text("two")
        with self.assertRaisesRegex(ValueError, "unpublished"):
            self.p.rpc({"op": "undo"})
        self.assertEqual(
            service.read(self.p.public / "state.json")["revision"], second["revision"]
        )

    def test_interrupted_design_has_a_durable_return_and_failed_receipt(self):
        j = self.p.query({"prompt": "Make a desk"})
        with self.p.locked() as s:
            s["jobs"][j["id"]].update(
                status="designing", startedAt=100, baseRevision=self.original
            )
            self.p.commit(s)
        later = service.Property()
        with patch.object(service.time, "time", return_value=200):
            later.tick()
        state = service.read(self.p.public / "state.json")
        transition = state["job"]
        self.assertEqual(transition["phase"], "returning")
        self.assertEqual(transition["returnAt"], 200)
        self.assertEqual(later.rpc({"op": "status"})["status"], "failed")
        self.assertEqual(state["revision"], self.original)
        with patch.object(service.time, "time", return_value=transition["clearAt"]):
            later.tick()
        self.assertIsNone(service.read(self.p.public / "state.json")["job"])

    def test_device_scoped_jobs_and_voice_retries(self):
        a = self.p.rpc(
            {
                "op": "query",
                "prompt": "Build a shed",
                "device": "room",
                "request_key": "voice/room/1",
            }
        )
        b = self.p.rpc(
            {
                "op": "query",
                "prompt": "Build the shed please",
                "device": "room",
                "request_key": "voice/room/1",
            }
        )
        self.assertEqual(a["id"], b["id"])
        self.assertEqual(self.p.rpc({"op": "status", "device": "pc"})["status"], "idle")
        with self.assertRaisesRegex(ValueError, "Unknown droid job"):
            self.p.rpc({"op": "status", "id": a["id"], "device": "pc"})
        self.assertEqual(
            self.p.rpc({"op": "status", "id": a["id"], "device": "room"})["id"], a["id"]
        )
        self.assertEqual(self.p.rpc({"op": "status", "device": "owner"})["id"], a["id"])

    def test_restart_recovers_half_published_transaction(self):
        (self.src / "change").write_text("new")
        second = self.p.rpc({"op": "publish"})
        with (
            patch.object(self.p, "finish", side_effect=RuntimeError("power loss")),
            self.assertRaisesRegex(RuntimeError, "power loss"),
        ):
            self.p.rpc({"op": "undo"})
        self.assertTrue((self.src / "change").is_file())
        other = service.Property()
        self.assertEqual(other.rpc({"op": "status"})["revision"], self.original)
        self.assertFalse((self.src / "change").exists())
        self.assertTrue(
            (other.public / "releases" / second["revision"] / "index.html").is_file()
        )

    def test_source_links_refused(self):
        (self.src / "bad").symlink_to("/etc/hostname")
        with self.assertRaisesRegex(ValueError, "regular files"):
            self.p.rpc({"op": "preview"})

    def publish_window(self, rules=None):
        manifest = fixture()
        manifest["fixtures"] = [
            {
                "id": "window",
                "name": "Window",
                "room": "greenhouse",
                "states": ["closed", "open"],
            }
        ]
        manifest["houseEvents"] = rules or []
        service.write(self.src / "property.json", manifest)
        return self.p.rpc({"op": "publish"})

    def test_remember_across_releases_undo_and_concurrent_writes(self):
        self.publish_window()
        req = {
            "op": "set_object",
            "object": "window",
            "expectedVersion": 0,
            "state": "open",
            "request_key": "request-1",
        }

        def set_value(value):
            try:
                return self.p.rpc(dict(req, state=value, request_key=value))
            except ValueError as exc:
                return str(exc)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(set_value, ["open", "closed"]))
        self.assertEqual(sum(isinstance(r, dict) for r in results), 1)
        self.assertTrue(any("changed" in r for r in results if isinstance(r, str)))
        req.pop("expectedVersion")
        original = self.p.rpc(req)
        self.p.rpc(dict(req, state="closed", request_key="later"))
        self.assertEqual(service.Property().rpc(req), original)
        with self.assertRaisesRegex(ValueError, "different object"):
            self.p.rpc(dict(req, state="closed"))
        inspect = {"op": "objects", "object": "window"}
        before = self.p.rpc(inspect)["object"]
        service.write(self.src / "property.json", fixture())
        self.p.rpc({"op": "publish"})
        self.assertEqual(self.p.rpc({"op": "objects"}), {"objects": []})
        self.p.undo()
        self.assertEqual(self.p.rpc(inspect)["object"], before)
        self.assertEqual(
            service.read(self.p.public / "state.json")["objects"],
            {"window": {"state": "closed"}},
        )

    def test_restart_reconciles_missed_daily_changes_before_manual_command(self):
        event = {"id": "air", "at": "07:00", "object": "window", "state": "open"}
        ts = lambda day, hour: datetime(2026, 12, day, hour).timestamp()
        with patch.object(service.time, "time", return_value=ts(1, 6)):
            self.publish_window(
                [event, dict(event, id="close", at="20:00", state="closed")]
            )
        inspect = {"op": "objects", "object": "window"}
        other = service.Property()
        with patch.object(service.time, "time", return_value=ts(3, 8)):
            record = other.rpc(inspect)["object"]
            self.assertEqual(
                (record["state"], record["updatedBy"], record["updatedAt"]),
                ("open", "resident", ts(3, 7)),
            )
            manual = other.rpc(
                {"op": "set_object", "object": "window", "state": "closed"}
            )["object"]
            other.tick()
            self.assertEqual(other.rpc(inspect)["object"], manual)
        with patch.object(service.time, "time", return_value=ts(4, 8)):
            self.assertEqual(other.rpc(inspect)["object"]["updatedBy"], "resident")

    def test_interrupted_object_write_is_recoverable_with_original_receipt(self):
        self.publish_window()
        req = {
            "op": "set_object",
            "object": "window",
            "state": "open",
            "expectedVersion": 0,
            "request_key": "interrupt",
        }
        with (
            patch.object(self.p, "finish", side_effect=RuntimeError("power loss")),
            self.assertRaises(RuntimeError),
        ):
            self.p.rpc(req)
        resumed = service.Property().rpc(req)
        self.assertEqual(resumed["object"]["version"], 1)
        self.assertEqual(
            service.read(self.p.public / "state.json")["objects"]["window"]["state"],
            "open",
        )

    def test_build_replay_records_the_object_values_seen_at_the_time(self):
        self.publish_window()

        def author(job, draft):
            manifest = service.read(draft / "property.json")
            self.p.rpc({"op": "set_object", "object": "window", "state": "open"})
            self.design(job, draft)
            changed = service.read(draft / "property.json")
            changed["fixtures"] = manifest["fixtures"]
            service.write(draft / "property.json", changed)

        self.p.run_agent = author
        job = self.p.query({"prompt": "Build a shed"})
        self.p.tick()
        state = service.read(self.p.public / "state.json")
        with patch.object(
            service.time, "time", return_value=state["job"]["clearAt"] + 1
        ):
            self.p.tick()
            self.p.rpc({"op": "set_object", "object": "window", "state": "closed"})
        self.p.rpc({"op": "replay", "id": job["id"]})
        frames = service.read(self.p.public / "replays" / (job["id"] + ".json"))[
            "objectFrames"
        ]
        self.assertEqual(
            [f["objects"]["window"]["state"] for f in frames], ["closed", "open"]
        )


if __name__ == "__main__":
    unittest.main()
