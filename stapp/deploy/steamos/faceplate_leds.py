"""Follow the selected faceplate scene from the SteamOS account that owns the Valve LED strip."""

import json
import os
import signal
import sys
import time
import urllib.request
from pathlib import Path


class Strip:
    def __init__(self, leds, backup):
        self.leds = leds
        self.backup = backup

    def pixel(self, index):
        return self.leds / f"valve-leds[{int(index)}]"

    @staticmethod
    def set(path, value):
        if path.read_text().strip() != value:
            path.write_text(value + "\n")

    def original(self):
        if self.backup.exists():
            return json.loads(self.backup.read_text())
        common = self.pixel(0)
        settings = {key: (common / key).read_text().strip()
                    for key in ("effect", "enabled", "brightness_scale")}
        pixels = {}
        for path in self.leds.glob("valve-leds[[]*]"):
            index = int(path.name.removeprefix("valve-leds[").removesuffix("]"))
            if (path / "multi_index").read_text().split() != ["red", "green", "blue"]:
                raise ValueError(f"Unexpected channel order on {path.name}")
            pixels[index] = [(path / key).read_text().strip() for key in ("brightness", "multi_intensity")]
        settings["pixels"] = pixels
        # Save every original value before the first write, including for recovery after a crash.
        tmp = self.backup.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings))
        tmp.replace(self.backup)
        return settings

    def apply(self, robot):
        if not robot and not self.backup.exists():
            return
        saved = self.original()
        common = self.pixel(0)
        if robot:
            self.set(common / "effect", "manual")
            if int(saved["brightness_scale"], 0) == 0:
                self.set(common / "brightness_scale", "0x37")
        for index, (brightness, color) in saved["pixels"].items():
            pixel = self.pixel(index)
            if robot and brightness == "0":
                brightness = (pixel / "max_brightness").read_text().strip()
            self.set(pixel / "brightness", brightness)
            self.set(pixel / "multi_intensity", "255 96 8" if robot else color)
        if not robot:
            self.set(common / "brightness_scale", saved["brightness_scale"])
            self.set(common / "effect", saved["effect"])
        self.set(common / "enabled", "1" if robot else saved["enabled"])
        if not robot:
            self.backup.unlink()


def follow(strip, origin):
    endpoint = origin.rstrip("/") + "/api/events?selection_only=true"
    while True:
        try:
            with urllib.request.urlopen(endpoint, timeout=40) as stream:
                for line in stream:
                    if line.startswith(b"data:"):
                        spec = json.loads(line[5:])["spec"]
                        strip.apply(spec.get("kind") == "scene" and spec.get("model") == "robot")
        except (OSError, ValueError) as error:
            print(f"Faceplate LEDs: {error}", file=sys.stderr, flush=True)
        time.sleep(2)


if __name__ == "__main__":
    origin = os.environ["STAPP_ORIGIN"]
    if not origin.startswith("https://"):
        sys.exit("Set STAPP_ORIGIN to the private HTTPS faceplate address.")
    strip = Strip(Path("/sys/class/leds"), Path(os.environ["XDG_RUNTIME_DIR"]) / "stapp-faceplate-leds.json")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        follow(strip, origin)
    finally:
        strip.apply(False)
