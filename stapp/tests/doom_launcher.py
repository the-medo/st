"""Display targeting and configuration preservation, without touching a desktop."""

import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "doom_launcher", Path(__file__).resolve().parents[1] / "deploy/doom/faceplate-doom.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class FaceplateTests(unittest.TestCase):
    target = {"output": "HDMI-A-1", "width": 800, "height": 480}

    def display(self, name, width=800, height=480, index=0):
        return dict(name=name, width=width, height=height, index=index)

    def test_tv_first_faceplate_second(self):
        displays = [self.display("DP-1", 3840, 2160), self.display("HDMI-A-1", index=1)]
        self.assertEqual(launcher.select_display(displays, self.target)["index"], 1)

    def test_wayland_model_name(self):
        displays = [self.display("TV", 1920, 1080), self.display("Small HDMI", index=1)]
        self.assertEqual(launcher.select_display(displays, self.target)["index"], 1)

    def test_missing_faceplate_never_falls_back_to_tv(self):
        with self.assertRaises(RuntimeError):
            launcher.select_display([self.display("TV", 1920, 1080)], self.target)

    def test_ambiguous_dimensions_fail(self):
        with self.assertRaises(RuntimeError):
            launcher.select_display([self.display("Small A"), self.display("Small B")], self.target)

    def test_named_display_with_wrong_resolution_fails(self):
        with self.assertRaises(RuntimeError):
            launcher.select_display([self.display("HDMI-A-1", 1920, 1080),
                                     self.display("Small B")], self.target)

    def test_update_preserves_player_settings_and_avoids_duplicates(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "doom.cfg"
            path.write_text('sfx_volume 4\nvideo_display 0\nvideo_display 3\njoystick_guid "old"\n')
            launcher.update_config(path, {"video_display": 1, "joystick_guid": "new"})
            result = path.read_text()
            self.assertIn("sfx_volume 4", result)
            self.assertEqual(result.count("video_display"), 1)
            self.assertIn('"new"', result)
            launcher.update_config(path, {"video_display": 1})
            self.assertEqual(result, path.read_text())

    def test_connector_identity_and_disconnect(self):
        with tempfile.TemporaryDirectory() as tmp:
            drm = Path(tmp)
            screen = drm / "card0-HDMI-A-1"
            screen.mkdir()
            (screen / "status").write_text("connected\n")
            (screen / "edid").write_bytes(b"faceplate")
            target = dict(self.target)
            target["edid_sha256"] = launcher.check_connector(target, drm)
            self.assertTrue(target["edid_sha256"])
            (screen / "edid").write_bytes(b"television")
            with self.assertRaises(RuntimeError):
                launcher.check_connector(target, drm)
            (screen / "status").write_text("disconnected\n")
            with self.assertRaises(RuntimeError):
                launcher.check_connector(self.target, drm)


if __name__ == "__main__":
    unittest.main()
