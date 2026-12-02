import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from deploy.steamos.faceplate_leds import Selection, Strip
from deploy.steamos.led_modes import MODES, frame


class StripTest(unittest.TestCase):
    def test_partial_apply_retry_and_restore_after_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            backup = root / "state.json"
            strip = Strip(root, backup)
            expected = {}
            for i, (color, brightness) in enumerate([("3 8 20", "0"), ("80 0 160", "91")]):
                path = strip.pixel(i)
                path.mkdir()
                settings = dict(multi_intensity=color, multi_index="red green blue",
                                brightness=brightness, max_brightness="255")
                if i == 0:
                    settings.update(effect="rainbow", enabled="0", brightness_scale="0x00")
                for key, value in settings.items():
                    (path / key).write_text(value + "\n")
                    expected[path / key] = value
            def partial(path, value):
                if path == strip.pixel(1) / "multi_intensity":
                    raise OSError("strip interrupted")
                return write(path, value)
            write = Path.write_text
            with patch.object(Path, "write_text", partial), self.assertRaises(OSError):
                strip.render("droid", 0)
            snapshot = json.loads(backup.read_text())
            strip.render("droid", 0)
            self.assertEqual(snapshot, json.loads(backup.read_text()))
            for i in [0, 1]:
                self.assertEqual((strip.pixel(i) / "multi_intensity").read_text().strip(), "255 96 8")
            self.assertEqual((strip.pixel(0) / "enabled").read_text().strip(), "1")
            self.assertEqual((strip.pixel(0) / "effect").read_text().strip(), "manual")
            strip.render("listening", 1)
            Strip(root, backup).restore()
            for path, value in expected.items():
                self.assertEqual(path.read_text().strip(), value)
            self.assertFalse(backup.exists())

    def test_patterns_are_distinct_animated_rgb_frames(self):
        signatures = set()
        for name in MODES:
            samples = [tuple(frame(name, step / 8, 17)) for step in range(48)]
            self.assertGreater(len(set(samples)), 1, name)
            self.assertTrue(all(0 <= c <= 255 for row in samples for pixel in row for c in pixel), name)
            signatures.add(tuple(samples))
        self.assertEqual(len(signatures), len(MODES))
        self.assertGreaterEqual(len(signatures), 20)

    def test_listening_both_ends_to_middle_and_back(self):
        for count in (1, 2, 16, 17):
            for t in (0, .25, 1, 1.5, 2):
                row = frame("listening", t, count)
                self.assertEqual(row, row[::-1])
        for t, target in [(0, 0), (.5, 4), (1, 8), (1.5, 4), (2, 0)]:
            row = frame("listening", t, 17)
            self.assertEqual(row[target], (0, 95, 255))
            self.assertEqual(max(row, key=lambda rgb: rgb[2]), row[target])

    def test_voice_overrides_and_expires_and_demo_returns_to_previous_choice(self):
        choice = Selection()
        choice.command("scene robot", 0)
        choice.command("set ocean", 1)
        choice.command("demo 2", 2)
        self.assertEqual(choice.current(4), ("transcribing", "demo"))
        choice.command("voice listening", 4)
        choice.command("voice listening", 6)
        self.assertEqual(choice.current(8), ("listening", "voice"))
        self.assertEqual(choice.current(8.5), ("droid", "demo"))
        choice.command("voice speaking", 9)
        choice.command("voice idle", 9.2)
        self.assertEqual(choice.current(42), ("ocean", "manual"))
        choice.command("auto", 43)
        self.assertEqual(choice.current(43), ("droid", "auto"))
        choice.command("scene other", 44)
        self.assertEqual(choice.current(44), (None, "auto"))
        for command in ["demo nan", "demo inf", "demo 0", "set unknown", "voice rainbow"]:
            with self.assertRaises(ValueError):
                choice.command(command, 45)
