#!/usr/bin/env python3
"""Control the Valve RGB strip from its owning SteamOS user session."""

import argparse
import fcntl
import json
import math
import os
import signal
import socket
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

if __package__:
    from .led_modes import MODES, frame
else:
    from led_modes import MODES, frame

SOCKET_NAME = "stapp-faceplate-leds.sock"
VOICE_CUES = {"listening", "transcribing", "speaking"}
FRAME_PERIOD = 1 / 20


class Strip:
    def __init__(self, leds, backup):
        self.leds = leds
        self.backup = backup
        self.paths = []
        self.colors = None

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

    def render(self, name, elapsed):
        common = self.pixel(0)
        if not self.paths:
            saved = self.original()
            self.set(common / "effect", "manual")
            if int(saved["brightness_scale"], 0) == 0:
                self.set(common / "brightness_scale", "0x37")
            paths = []
            for index in sorted(saved["pixels"], key=int):
                pixel = self.pixel(index)
                brightness, _ = saved["pixels"][index]
                self.set(pixel / "brightness", brightness if brightness != "0"
                         else (pixel / "max_brightness").read_text().strip())
                paths.append(pixel / "multi_intensity")
            self.paths = paths
        colors = frame(name, elapsed, len(self.paths))
        for i, color in enumerate(colors):
            if self.colors is None or color != self.colors[i]:
                self.paths[i].write_text("%d %d %d\n" % color)
        if self.colors is None:
            self.set(common / "enabled", "1")
        self.colors = colors

    def restore(self):
        if not self.backup.exists():
            return
        saved = self.original()
        common = self.pixel(0)
        for index, (brightness, color) in saved["pixels"].items():
            pixel = self.pixel(index)
            self.set(pixel / "brightness", brightness)
            self.set(pixel / "multi_intensity", color)
        for key in ("brightness_scale", "effect", "enabled"):
            self.set(common / key, saved[key])
        self.backup.unlink()
        self.paths = []
        self.colors = None


class Selection:
    def __init__(self):
        self.robot = False
        self.manual = None
        self.demo = None
        self.voice = None
        self.voice_until = 0

    def command(self, message, now):
        match message.split():
            case ["status"]:
                pass
            case ["scene", scene] if scene in {"robot", "other"}:
                self.robot = scene == "robot"
            case ["voice", cue] if cue in VOICE_CUES or cue == "idle":
                self.voice = None if cue == "idle" else cue
                self.voice_until = now + 2.5
            case ["set", mode] if mode in MODES:
                self.manual = mode
                self.demo = None
            case ["auto"]:
                self.manual = self.demo = None
            case ["demo", value]:
                seconds = float(value)
                if not math.isfinite(seconds) or not 1 <= seconds <= 60:
                    raise ValueError("Use 1 to 60 seconds per mode")
                self.demo = now, seconds
            case _:
                raise ValueError("Unknown LED command or mode")

    def current(self, now):
        if self.voice and now < self.voice_until:
            return self.voice, "voice"
        if self.demo:
            start, seconds = self.demo
            index = int((now - start) / seconds)
            if index < len(MODES):
                return tuple(MODES)[index], "demo"
            self.demo = None
        if self.manual:
            return self.manual, "manual"
        return ("droid" if self.robot else None), "auto"


def follow_scene(origin, address):
    endpoint = origin.rstrip("/") + "/api/events?selection_only=true"
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sender:
        while True:
            try:
                with urllib.request.urlopen(endpoint, timeout=40) as stream:
                    for line in stream:
                        if line.startswith(b"data:"):
                            spec = json.loads(line[5:])["spec"]
                            robot = spec.get("kind") == "scene" and spec.get("model") == "robot"
                            sender.sendto(b"scene robot" if robot else b"scene other", address)
            except (OSError, ValueError, KeyError) as error:
                print(f"Faceplate LEDs: {error}", file=sys.stderr, flush=True)
            time.sleep(2)


def serve(strip, origin, runtime):
    address = str(runtime / SOCKET_NAME)
    selection = Selection()
    with (runtime / "stapp-faceplate-leds.lock").open("a") as lock, socket.socket(
        socket.AF_UNIX, socket.SOCK_DGRAM
    ) as listener:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        Path(address).unlink(missing_ok=True)
        listener.bind(address)
        try:
            threading.Thread(target=follow_scene, args=(origin, address), daemon=True).start()
            previous = None
            started = time.monotonic()
            while True:
                now = time.monotonic()
                mode, source = selection.current(now)
                if (mode, source) != previous:
                    started = now
                    if mode is None:
                        strip.restore()
                    previous = mode, source
                if mode:
                    strip.render(mode, now - started)
                # A released strip sleeps until the next scene, voice or owner command.
                timeout = None
                if mode:
                    period = .125 if mode == "droid" else FRAME_PERIOD
                    timeout = max(.001, period - (time.monotonic() - now))
                listener.settimeout(timeout)
                try:
                    packet, client = listener.recvfrom(1024)
                except TimeoutError:
                    continue
                try:
                    received = time.monotonic()
                    selection.command(packet.decode(), received)
                    mode, source = selection.current(received)
                    reply = {"mode": mode or "original", "source": source, "manual": selection.manual}
                except ValueError as error:
                    reply = {"error": str(error)}
                if client:
                    try:
                        listener.sendto(json.dumps(reply).encode(), client)
                    except (FileNotFoundError, ConnectionRefusedError):
                        pass  # The requesting CLI has already exited.
        finally:
            Path(address).unlink(missing_ok=True)
            strip.restore()


def request(runtime, message):
    with tempfile.TemporaryDirectory(dir=runtime) as directory, socket.socket(
        socket.AF_UNIX, socket.SOCK_DGRAM
    ) as client:
        client.bind(str(Path(directory) / "reply"))
        client.settimeout(2)
        client.sendto(message.encode(), str(runtime / SOCKET_NAME))
        reply = json.loads(client.recv(1024))
        if "error" in reply:
            raise ValueError(reply["error"])
        return reply


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("serve", "list", "auto", "status"):
        commands.add_parser(name)
    commands.add_parser("set").add_argument("mode", choices=MODES)
    commands.add_parser("demo").add_argument("--seconds", type=float, default=4,
                                             help="seconds per mode (1–60)")
    args = parser.parse_args()
    if args.command == "list":
        for name, (_, description) in MODES.items():
            print(f"{name:14} {description}")
        return
    runtime = Path(os.environ["XDG_RUNTIME_DIR"])
    if args.command == "serve":
        origin = os.environ.get("STAPP_ORIGIN", "")
        if not origin.startswith("https://"):
            parser.exit(1, "Set STAPP_ORIGIN to the private HTTPS faceplate address.\n")
        strip = Strip(Path("/sys/class/leds"), runtime / "stapp-faceplate-leds.json")
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        serve(strip, origin, runtime)
        return
    message = args.command
    if args.command == "set":
        message += " " + args.mode
    elif args.command == "demo":
        message += " " + str(args.seconds)
    try:
        print(json.dumps(request(runtime, message)))
    except (OSError, ValueError) as error:
        parser.exit(1, f"LED controller: {error}\n")


if __name__ == "__main__":
    main()
