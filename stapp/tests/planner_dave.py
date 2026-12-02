"""Bidirectional planner checks against real isolated DAVe and Radicale servers."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("legacy_tests", ROOT / "tests/planner.py")
legacy_tests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(legacy_tests)
spec = importlib.util.spec_from_file_location("dave_adapter", ROOT / "runtime/planner_dave.py")
adapter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(adapter)
legacy = legacy_tests.module
CHECKOUT = Path(os.environ.get("DAVE_CHECKOUT", ROOT / "apps/dave"))


@unittest.skipUnless(shutil.which("node") and (CHECKOUT / "packages/backend/dist/server.js").is_file(), "Build the pinned DAVe checkout and put Node on PATH")
class SharedPlanner(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        legacy_tests.Backend.setUpClass.__func__(cls)
        cls.dave_port = legacy_tests.port()
        cls.dave_log = (cls.root / "dave.log").open("w+")
        cls.dave = subprocess.Popen([shutil.which("node"), str(CHECKOUT / "packages/backend/dist/server.js")],
            cwd=CHECKOUT, stdout=cls.dave_log, stderr=cls.dave_log,
            env={**os.environ, "NODE_ENV": "production", "BIND_ADDRESS": "127.0.0.1", "PORT": str(cls.dave_port),
                 "DAV_BASE_URL": f"http://127.0.0.1:{cls.port}", "SESSION_SECRET": "temporary-fixture-secret-" * 3,
                 "DATA_DIR": str(cls.root / "dave-data"), "FRONTEND_DIST": str(CHECKOUT / "packages/frontend/dist")})
        for _ in range(100):
            try:
                with legacy_tests.socket.create_connection(("127.0.0.1", cls.dave_port), timeout=.1):
                    return
            except OSError:
                time.sleep(.05)
        raise RuntimeError("Isolated DAVe did not start")

    @classmethod
    def tearDownClass(cls):
        cls.dave.terminate(); cls.dave.wait(timeout=5); cls.dave_log.close()
        legacy_tests.Backend.tearDownClass.__func__(cls)

    def setUp(self):
        self.data = self.root / str(uuid.uuid4())
        self.config = {"url": f"http://127.0.0.1:{self.port}/stapp/{self.data.name}/", "username": "stapp", "password": "test",
                       "backend": "dave", "dave_url": f"http://127.0.0.1:{self.dave_port}", "default_calendar_id": self.data.name}
        self.old = legacy.Planner(self.config, self.data / "legacy")
        self.old.dav.ensure_collection()
        self.shared = adapter.DavePlanner(self.config, self.data / "shared", legacy.Planner, legacy.PlannerError)
        self.shared.ensure_collection()
        self.addCleanup(self.shared.db.close)
        self.addCleanup(self.old.db.close)

    def call(self, action, args=None, key=None):
        return self.shared.call({"action": action, "args": args or {}, "key": key or str(uuid.uuid4())})

    def save(self, **args):
        return self.call("save", args)

    def test_listing_polls_once_a_minute_but_refresh_and_writes_are_immediate(self):
        with patch.object(adapter.time, "monotonic", return_value=100) as clock, \
             patch.object(self.shared, "request", wraps=self.shared.request) as read:
            self.call("list")
            initial = read.call_count
            clock.return_value = 159
            self.call("list")
            self.assertEqual(read.call_count, initial)
            clock.return_value = 160
            self.call("list")
            self.assertGreater(read.call_count, initial)
            initial = read.call_count
            self.call("list", {"fresh": True})
            self.assertGreater(read.call_count, initial)
            task = self.save(kind="task", title="Immediate local edit")
            self.assertIn(task["id"], [r["id"] for r in self.call("list")["records"]])

    def web_task(self, task_id):
        return self.shared.request("GET", "/api/tasks/" + task_id)

    def test_write_invalidates_the_listing_during_the_first_minute_of_uptime(self):
        with patch.object(adapter.time, "monotonic", return_value=10):
            self.call("list")
            task = self.save(kind="task", title="Immediate edit after startup")
            self.assertIn(task["id"], [r["id"] for r in self.call("list")["records"]])

    def test_smart_task_and_independent_deadline_survive_web_edits_and_completion(self):
        for phrase, rule in [("every 1st", "FREQ=MONTHLY;BYMONTHDAY=1"),
                             ("every tue", "FREQ=WEEKLY;BYDAY=TU"),
                             ("every 23rd Nov", "FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=23")]:
            with self.subTest(phrase=phrase):
                title = phrase + " Faktura"
                due = self.call("parse_task", {"title":title,"zone":"Europe/Paris"})["schedule"]["due"]
                task = self.save(kind="task", title=title, zone="Europe/Paris", deadline="2032-12-15", priority=5, location="Front desk")
                web = self.web_task(task["id"])
                self.assertEqual((web["data"]["summary"],web["data"]["due"],web["data"]["rrule"]), ("Faktura",due,rule))
                self.assertEqual(web["data"]["stDeadline"], "2032-12-15")
                self.assertEqual((web["data"]["priority"], web["data"]["location"]), (5, "Front desk"))
                web["data"].update(location="Office", description="Web edit", stDeadline="2033-01-01")
                self.shared.request("PUT", "/api/tasks/" + task["id"], {"etag":web["etag"], "data":web["data"]})
                current = self.call("get", {"id":task["id"]})
                following = self.call("complete", {"id":current["id"], "version":current["version"]})
                self.assertGreater(following["due"], due)
                self.assertEqual((following["location"], following["priority"]), ("Office", 5))
                self.assertEqual(following["deadline"], "2033-01-01")
                self.assertEqual(following["recurrence_rule"], rule)

    def test_existing_faceplate_task_and_new_web_task_share_edits_and_conflicts(self):
        old = self.old.call({"action": "save", "args": {"kind": "task", "title": "Existing faceplate task"}, "key": str(uuid.uuid4())})
        self.assertIn(old["id"], [r["id"] for r in self.call("list", {"fresh": True})["records"]])
        web = self.web_task(old["id"])
        web["data"].update(summary="Web edit", categories=["shared"], priority=2,
                           alarms=[{"action": "DISPLAY", "trigger": "-PT15M", "description": "reminder"}])
        self.shared.request("PUT", "/api/tasks/" + old["id"], {"data": web["data"], "etag": web["etag"]})
        current = self.call("get", {"id": old["id"]})
        self.assertEqual(current["title"], "Web edit")
        with self.assertRaises(legacy.PlannerError) as failure:
            self.save(id=old["id"], version=old["version"], title="Stale edit")
        self.assertEqual(failure.exception.status, 409)
        saved = self.save(id=current["id"], version=current["version"], title="Faceplate edit")
        web = self.web_task(saved["id"])
        self.assertEqual(web["data"]["summary"], "Faceplate edit")
        self.assertEqual(web["data"]["categories"], ["shared"])
        self.assertEqual(len(web["data"]["alarms"]), 1)
        web["data"].update(uid=str(uuid.uuid4()), summary="Created in web")
        created = self.shared.request("POST", "/api/tasks", {"data": web["data"]})
        listing = self.call("list", {"fresh": True})
        self.assertIn(created["uid"], [r["id"] for r in listing["records"]])
        self.shared.request("DELETE", "/api/tasks/" + created["uid"] + "?etag=" + adapter.quote(created["etag"]))
        self.assertNotIn(created["uid"], [r["id"] for r in self.call("list", {"fresh": True})["records"]])

    def test_completion_uses_dave_recurrence_and_never_replays_ambiguous_writes(self):
        today = datetime.now(timezone.utc).date().isoformat()
        task = self.save(kind="task", title="Recurring shared task", due=today,
                         recurrence={"frequency": "weekly", "count": 3})
        original_web_task = self.web_task(task["id"])
        key = str(uuid.uuid4())
        args = {"id": task["id"], "version": task["version"]}
        completed = self.call("complete", args, key)
        self.assertFalse(completed["done"])
        self.assertGreater(completed["due"], today)
        self.assertEqual(self.call("complete", args, key), completed)
        before = self.shared.request("GET", "/api/tasks")["total"]
        original_web_task["data"]["status"] = "COMPLETED"
        with self.assertRaises(legacy.PlannerError):
            self.shared.request("PUT", "/api/tasks/" + task["id"],
                                {"data": original_web_task["data"], "etag": original_web_task["etag"]})
        self.assertEqual(self.shared.request("GET", "/api/tasks")["total"], before)
        original = self.shared.request
        def lose_response(method, path, data=None, **kwargs):
            result = original(method, path, data, **kwargs)
            if method == "PUT" and path.startswith("/api/tasks/"):
                raise legacy.PlannerError("Lost response", 503)
            return result
        key = str(uuid.uuid4())
        args = {"id": completed["id"], "version": completed["version"]}
        with patch.object(self.shared, "request", side_effect=lose_response):
            with self.assertRaises(legacy.PlannerError):
                self.call("complete", args, key)
        with self.assertRaises(legacy.PlannerError) as failure:
            self.call("complete", args, key)
        self.assertEqual(failure.exception.status, 409)
        self.assertEqual(self.shared.request("GET", "/api/tasks")["total"], before + 1)
        current = self.call("get", {"id": task["id"]})
        self.assertEqual(current["completion_count"], 2)
        self.assertEqual([entry["due"] for entry in current["history"]], [today, completed["due"]])

    def test_recurring_history_follows_the_original_task_across_clients(self):
        due = (datetime.now(timezone.utc).date() + timedelta(days=1)).isoformat()
        task = self.save(kind="task", title="Invoice", due=due, recurrence={"frequency": "daily", "count": 2})
        other = self.save(kind="task", title="Invoice", due=due)
        path = "/api/tasks/" + task["id"]
        web = self.web_task(task["id"])
        web["data"].update(status="COMPLETED", stHistory=[], stCompletionCount=40)
        first = self.shared.request("PUT", path, {"data": web["data"], "etag": web["etag"]})
        self.assertEqual(first["data"]["stCompletionCount"], 1)
        following = self.call("get", {"id": task["id"]})
        self.assertEqual([entry["due"] for entry in following["history"]], [due])
        self.assertFalse(following["done"])
        project = self.save(kind="project", title="Bills")
        moved = self.save(id=task["id"], version=following["version"], title="Send invoice", project_id=project["id"])
        done = self.call("complete", {"id": moved["id"], "version": moved["version"]})
        self.assertTrue(done["done"])
        self.assertEqual(done["completion_count"], 2)
        self.assertEqual([entry["due"] for entry in done["history"]], [due, following["due"]])
        self.assertEqual(done["last_completed_at"], done["history"][-1]["completed_at"])
        for entry in done["history"]:
            self.assertIsNotNone(datetime.fromisoformat(entry["completed_at"]).tzinfo)
        # Web forms may send just the editable fields. Editing a completed task
        # and reopening it must both retain the completed occurrences.
        web = self.web_task(task["id"])
        web["data"].pop("stHistory")
        web["data"].pop("stCompletionCount")
        web["data"]["description"] = "Already paid"
        edited = self.shared.request("PUT", path, {"data": web["data"], "etag": web["etag"]})
        reopened = self.save(id=task["id"], version=edited["etag"], done=False)
        self.assertFalse(reopened["done"])
        self.assertEqual(reopened["history"], done["history"])
        self.assertEqual(self.call("get", {"id": other["id"]})["history"], [])
        fresh = self.call("list", {"fresh": True})["records"]
        summary = next(r for r in fresh if r["id"] == task["id"])
        self.assertEqual(summary["completion_count"], 2)
        self.assertNotIn("history", summary)
        self.assertEqual(self.call("get", {"id": task["id"]})["history"], done["history"])

    def test_shared_task_preserves_completions_from_the_legacy_planner(self):
        old = self.old.call({"action": "save", "args": {"kind": "task", "title": "Call back"}, "key": str(uuid.uuid4())})
        old = self.old.call({"action": "complete", "args": {"id": old["id"], "version": old["version"]}, "key": str(uuid.uuid4())})
        self.call("list", {"fresh": True})
        current = self.call("get", {"id": old["id"]})
        self.assertEqual(current["history"], old["history"])
        again = self.save(id=old["id"], version=current["version"], done=False)
        done = self.call("complete", {"id": old["id"], "version": again["version"]})
        self.assertEqual(done["completion_count"], 2)
        self.assertEqual(done["history"][0], old["history"][0])
        self.assertIsNone(done["history"][1]["due"])

    def test_projects_are_dave_collections_and_keep_faceplate_visibility(self):
        project = self.save(kind="project", title="Shared project", color="#12ab34", visible_on_screen=False)
        task = self.save(kind="task", title="Project task", project_id=project["id"])
        web = self.web_task(task["id"])
        self.assertNotEqual(web["collectionId"], self.data.name)
        with self.assertRaises(legacy.PlannerError):
            self.call("delete", {"id": project["id"], "version": project["version"]})
        self.shared.request("PATCH", "/api/calendars/" + web["collectionId"], {"displayName": "Web project rename", "color": "#987654"})
        projects = self.call("list", {"fresh": True})["projects"]
        changed = next(p for p in projects if p["id"] == project["id"])
        self.assertEqual(changed["title"], "Web project rename")
        self.assertFalse(changed["visible_on_screen"])
        self.assertEqual(changed["color"], "#987654")
        self.call("delete", {"id": task["id"], "version": task["version"]})
        self.call("delete", {"id": changed["id"], "version": changed["version"]})

    def test_events_are_shared_and_preserve_alarms(self):
        start = (datetime.now(timezone.utc) + timedelta(days=1)).replace(microsecond=0)
        event = self.save(kind="event", title="Faceplate event", starts=start.isoformat(), ends=(start + timedelta(hours=1)).isoformat())
        self.call("list", {"fresh": True})
        raw = self.shared.sources[event["id"]][1]
        raw["data"].update(summary="Web event edit", location="Kept location", alarms=[{"action": "DISPLAY", "trigger": "-PT10M", "description": "reminder"}])
        self.shared.request("PUT", "/api/events/" + raw["id"], {"data": raw["data"], "etag": raw["etag"]})
        event = next(r for r in self.call("list", {"fresh": True})["records"] if r["id"] == event["id"])
        self.assertEqual(event["title"], "Web event edit")
        self.shared.request("PATCH", "/api/calendars/" + event["web_calendar"], {"displayName": "Team", "color": "#775599"})
        updated = next(r for r in self.call("list", {"fresh": True})["records"] if r["id"] == event["id"])
        self.assertEqual(updated["calendar_color"][:7].lower(), "#775599")
        self.save(id=event["id"], version=event["version"], title="Faceplate event rename")
        self.call("list", {"fresh": True})
        raw = self.shared.sources[event["id"]][1]
        self.assertEqual(raw["data"]["location"], "Kept location")
        self.assertEqual(len(raw["data"]["alarms"]), 1)
        self.call("delete", {"id": event["id"], "version": raw["etag"]})
        self.assertNotIn(event["id"], [r["id"] for r in self.call("list", {"fresh": True})["records"]])


if __name__ == "__main__":
    unittest.main()
