import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from deploy.steamos.faceplate_leds import Strip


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
                Strip.set(path, value)
            with patch.object(strip, "set", side_effect=partial), self.assertRaises(OSError):
                strip.apply(True)
            snapshot = json.loads(backup.read_text())
            strip.apply(True)
            self.assertEqual(snapshot, json.loads(backup.read_text()))
            for i in [0, 1]:
                self.assertEqual((strip.pixel(i) / "multi_intensity").read_text().strip(), "255 96 8")
            self.assertEqual((strip.pixel(0) / "enabled").read_text().strip(), "1")
            self.assertEqual((strip.pixel(0) / "effect").read_text().strip(), "manual")
            Strip(root, backup).apply(False)
            for path, value in expected.items():
                self.assertEqual(path.read_text().strip(), value)
            self.assertFalse(backup.exists())
