"""Private service fixtures only. Do not query any household endpoints."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
import household as h


class Household(unittest.TestCase):
    def test_limit_fields_and_handle_unavailable(self):
        def state(name, value, **attributes):
            return dict(entity_id=name, state=value, attributes=attributes)
        rows = [state("sensor.test_status_p_2_2", "Busy", friendly_name="Private"),
                state("sensor.test_door_state_p_2_9", "Closed And Can Be Opened"),
                state("weather.home", "rainy"), state("fan.a", "unavailable"),
                state("light.wiz_a", "on", rgb_color=[33, 99, 77], brightness=106),
                state("light.wiz_b", "off"), state("binary_sensor.doorstep", "off")]
        data = h.home_states(rows, {"parcel": "binary_sensor.doorstep"})
        self.assertEqual(data, dict(washer="busy", closed=True, rain=True, parcel=False,
                                    lights=[[33, 99, 77, 106], [255, 202, 139, 0]]))
        rows.append(state("sensor.other_status_p_2_2", "Idle"))
        self.assertNotIn("washer", h.home_states(rows, {}))
        self.assertEqual(h.home_states(rows, {"washer": "sensor.other_status_p_2_2"})["washer"], "idle")

    def test_confirmed_completion_and_no_replay(self):
        data = h.project({}, {"washer":"done", "printer":"done", "rain":True}, 100)
        self.assertEqual(data["notices"], [])
        data = h.project(data, {"washer":"busy", "printer":"busy", "rain":False}, 110)
        data = h.project(data, {"washer":"idle", "printer":"paused", "rain":True}, 120)
        data = h.project(data, {"printer":"done", "rain":True}, 130)
        self.assertEqual([n["kind"] for n in data["notices"]], ["rain", "printer"])
        self.assertEqual(h.project(data, {"printer":"done"}, 140)["notices"], data["notices"])
        self.assertFalse(h.project(data, {"printer":"done"}, 230)["notices"])
        self.assertFalse(h.project(h.project({}, {"washer":"busy"}, 0), {"washer":"done"}, 61)["notices"])

    def test_laundry_reminder_requires_continuous_closed_door(self):
        for opened in (False, True):
            data = h.project({}, {"washer":"busy"}, 1)
            for now in range(10, 680, 10):
                data = h.project(data, {"washer":"done", "closed":not (opened and now == 100)}, now)
            self.assertEqual([n["kind"] for n in data["notices"]],
                             ["washer"] if opened else ["washer", "laundry"])

    def test_fair_visits_and_early_return(self):
        signals = {"agents":True, "movie":True, "washer":"busy"}
        data = h.project({}, signals, 1000)
        self.assertEqual(data["trip"]["kind"], "washer")
        signals["washer"] = "idle"
        for now in range(1010, 1080, 10):
            data = h.project(data, signals, now)
            self.assertEqual(data["trip"]["end"], 1071)
        data = h.project(data, signals, 1100)
        self.assertEqual(data["trip"]["kind"], "movie")
        for now in range(1110, 1250, 10):
            data = h.project(data, signals, now)
        self.assertEqual(data["trip"]["kind"], "agents")
        for now in range(1250, 1420, 10):
            data = h.project(data, signals, now)
        self.assertIsNone(data["trip"])

    def test_wash_event_after_fast_shutdown(self):
        data = h.project({}, {"washer":"busy"}, 1000)
        data = h.project(data, {"washer":"idle", "washEnd":1009}, 1010)
        data = h.project(data, {"washer":"idle", "washEnd":1009}, 1020)
        self.assertEqual(data["notices"], [{"kind":"washer", "at":1010}])

    def test_weather_is_opt_in_and_cached(self):
        forecast = h.Weather()
        payload = {"current": {"rain": 0.1, "showers": 0, "time":time.time()}}
        with patch.object(h, "fetch", return_value=payload) as fetch:
            self.assertEqual(forecast.read({}), {})
            fetch.assert_not_called()
            for _ in range(2):
                self.assertEqual(forecast.read({"weatherLocation":[50,14]}), {"rain":True, "openMeteo":True})
            fetch.assert_called_once()

    def test_printer_heartbeat(self):
        with tempfile.TemporaryDirectory() as root, patch.object(h, "HOME", Path(root)):
            path = Path(root) / ".local/share/prusa-connect/config/config.d/history.db"
            path.parent.mkdir(parents=True)
            with sqlite3.connect(path) as db:
                db.executescript("CREATE TABLE history_series(series_id,metric);"
                                 "CREATE TABLE history_sample(series_id,at_us,text_value);"
                                 "INSERT INTO history_series VALUES(1,'/state');"
                                 "INSERT INTO history_sample VALUES(1,1,'PRINTING');")
                self.assertEqual(h.prusa({}), {})
                db.execute("INSERT INTO history_sample VALUES(1,?,'PRINTING')", (time.time()*1e6,))
                db.commit()
                self.assertEqual(h.prusa({}), {"printer":"busy"})

    def test_no_session_details(self):
        row = dict(NowPlayingItem=dict(Name="Private", Type="Movie"), PlayState={"IsPaused":False})
        with patch.object(h, "fetch", return_value=[row]):
            self.assertEqual(h.jellyfin({"jellyfinToken":"private"}), {"movie":True})
            row["PlayState"]["IsPaused"] = True
            self.assertEqual(h.jellyfin({"jellyfinToken":"private"}), {"movie":False})
        with patch.object(h.subprocess, "check_output", return_value=json.dumps([
            {"agent_status":"working","title":"Private"}])):
            self.assertEqual(h.agents({}), {"agents":True})


if __name__ == "__main__":
    unittest.main()
