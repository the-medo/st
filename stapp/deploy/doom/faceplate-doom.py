#!/usr/bin/env python3
"""Launch native Chocolate Doom on one explicitly configured faceplate."""

import argparse
import ctypes as C
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

APP = "org.chocolate_doom.ChocolateDoom"

# Chocolate Doom 3.1's SDL controller bindings. Virtual buttons 0..6 map to
# RT, A, LT, LB, RB, Start and Y; SDL's extra trigger buttons are 21 and 22.
DEFAULT = {
    "use_joystick": 1,
    "joyb_fire": 0,
    "joyb_use": 1,
    "joyb_speed": 2,
    "joyb_strafe": -1,
    "snd_musicdevice": 3,
    "screenblocks": 10,
}
EXTRA = {
    "use_gamepad": 1,
    "use_analog": 1,
    "joystick_x_axis": 2,
    "joystick_y_axis": 1,
    "joystick_strafe_axis": 0,
    "joystick_look_axis": -1,
    "joystick_x_dead_zone": 15,
    "joystick_y_dead_zone": 15,
    "joystick_strafe_dead_zone": 15,
    "joyb_strafeleft": -1,
    "joyb_straferight": -1,
    "joyb_prevweapon": 3,
    "joyb_nextweapon": 4,
    "joyb_menu_activate": 5,
    "joyb_toggle_automap": 6,
    **{f"joystick_physical_button{i}": button
       for i, button in enumerate([22, 0, 21, 9, 10, 6, 3])},
    "fullscreen": 1,
    "fullscreen_width": 0,
    "fullscreen_height": 0,
    "aspect_ratio_correct": 1,
    "integer_scaling": 1,
    "png_screenshots": 1,
    "show_endoom": 0,
}


def update_config(path, values):
    """Update selected values, preserving the user's other settings."""
    lines = path.read_text().splitlines() if path.exists() else []
    remaining = dict(values)
    result = []
    for line in lines:
        key = line.split(maxsplit=1)[0] if line.strip() else ""
        if key in values:
            if key in remaining:
                result.append(f"{key:30} {json.dumps(remaining.pop(key))}")
        else:
            result.append(line)
    result.extend(f"{key:30} {json.dumps(value)}" for key, value in remaining.items())
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text("\n".join(result) + "\n")
    temp.replace(path)


def select_display(displays, target):
    # SDL2's Wayland backend may return a model name instead of a connector.
    # In that case accept only a unique display with the configured dimensions.
    named = [d for d in displays if d["name"] == target["output"]]
    candidates = named or [d for d in displays
                           if (d["width"], d["height"]) ==
                           (target["width"], target["height"])]
    if len(candidates) != 1:
        raise RuntimeError("The faceplate is missing or ambiguous. Connect it and "
                           "use Desktop Mode; refusing to launch on another screen.")
    chosen = candidates[0]
    if (chosen["width"], chosen["height"]) != (target["width"], target["height"]):
        raise RuntimeError("The configured faceplate has an unexpected resolution.")
    return chosen


def check_connector(target, drm=Path("/sys/class/drm")):
    matches = [p for p in drm.glob("card*-*")
               if p.name.split("-", 1)[1] == target["output"]
               and (p / "status").read_text().strip() == "connected"]
    if len(matches) != 1:
        raise RuntimeError("The configured HDMI faceplate is not connected.")
    edid = (matches[0] / "edid").read_bytes()
    digest = hashlib.sha256(edid).hexdigest() if edid else None
    if target.get("edid_sha256") and digest != target["edid_sha256"]:
        raise RuntimeError("A different screen is connected to the faceplate's HDMI port.")
    return digest


def inspect_sdl():
    class Rect(C.Structure):
        _fields_ = [(name, C.c_int) for name in ("x", "y", "w", "h")]

    class Guid(C.Structure):
        _fields_ = [("data", C.c_ubyte * 16)]

    sdl = C.CDLL("libSDL2-2.0.so.0")
    sdl.SDL_GetError.restype = C.c_char_p
    sdl.SDL_GetDisplayName.restype = C.c_char_p
    sdl.SDL_GameControllerNameForIndex.restype = C.c_char_p
    sdl.SDL_JoystickGetDeviceGUID.restype = Guid
    sdl.SDL_JoystickGetGUIDString.argtypes = [Guid, C.c_char_p, C.c_int]
    if sdl.SDL_Init(0x20 | 0x2000) != 0:  # VIDEO | GAMECONTROLLER
        raise RuntimeError("Cannot open the graphical session: " +
                           sdl.SDL_GetError().decode(errors="replace"))
    try:
        displays = []
        for i in range(sdl.SDL_GetNumVideoDisplays()):
            bounds = Rect()
            if sdl.SDL_GetDisplayBounds(i, C.byref(bounds)) != 0:
                raise RuntimeError("Cannot inspect display bounds")
            displays.append({"index": i, "name": sdl.SDL_GetDisplayName(i).decode(),
                             "width": bounds.w, "height": bounds.h})
        controllers = []
        for i in range(sdl.SDL_NumJoysticks()):
            if sdl.SDL_IsGameController(i):
                guid = C.create_string_buffer(33)
                sdl.SDL_JoystickGetGUIDString(sdl.SDL_JoystickGetDeviceGUID(i), guid, 33)
                controllers.append({"index": i, "guid": guid.value.decode(),
                                    "name": sdl.SDL_GameControllerNameForIndex(i).decode(),
                                    "type": sdl.SDL_GameControllerTypeForIndex(i)})
        return displays, controllers
    finally:
        sdl.SDL_Quit()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Inspect screen and controller only")
    parser.add_argument("--setup", action="store_true", help="Open Chocolate Doom's settings")
    parser.add_argument("--mute", action="store_true")
    args = parser.parse_args()
    base = Path(__file__).resolve().parent
    target = json.loads((base / "display.json").read_text())
    native = os.environ.get("STAPP_DOOM_NATIVE") == str(base)
    if os.environ.get("FLATPAK_ID") != APP and not native:
        desktop = " ".join(os.environ.get(key, "") for key in
                           ("XDG_CURRENT_DESKTOP", "XDG_SESSION_DESKTOP", "DESKTOP_SESSION")).lower()
        if "gamescope" in desktop:
            raise RuntimeError("Use Desktop Mode for the dedicated faceplate launcher.")
        check_connector(target)
        if target.get("native"):
            # Use SteamOS's current SDL controller driver. Older Flatpak
            # runtimes may not recognize newer Steam Controller hardware.
            environment = dict(os.environ)
            environment["STAPP_DOOM_NATIVE"] = str(base)
            environment["LD_LIBRARY_PATH"] = str(base / "native/lib")
            environment["OPL_DRIVER"] = "SDL"
            os.execve(sys.executable, [sys.executable, str(Path(__file__).resolve()),
                                      *sys.argv[1:]], environment)
        command = ["flatpak", "run", "--user", "--device=input",
                   "--filesystem=" + str(base), "--env=OPL_DRIVER=SDL",
                   "--command=python3", APP, str(Path(__file__).resolve()), *sys.argv[1:]]
        return subprocess.call(command)

    displays, controllers = inspect_sdl()
    print(json.dumps({"displays": displays, "controllers": controllers}), flush=True)
    display = select_display(displays, target)
    if args.check:
        if not controllers:
            raise RuntimeError("Screen found, but no supported gamepad is connected. "
                               "Turn on the controller and try again.")
        return 0

    profile = base / "profile"
    profile.mkdir(exist_ok=True)
    lock = (profile / "running.lock").open("w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError("Chocolate Doom is already running on the faceplate.")
    os.set_inheritable(lock.fileno(), True)
    default = profile / "default.cfg"
    extra = profile / "chocolate-doom.cfg"
    if not default.exists():
        update_config(default, DEFAULT)
    if not extra.exists():
        update_config(extra, EXTRA)
    update_config(extra, {"video_display": display["index"]})
    if controllers:
        # Retain the configured controller if present; otherwise use the first
        # SDL-supported pad. Detect at each launch, since indices can change.
        match = re.search(r'^joystick_guid\s+"([a-f0-9]+)"', extra.read_text(), re.M)
        controller = next((c for c in controllers if match and c["guid"] == match[1]),
                          controllers[0])
        update_config(extra, {"joystick_guid": controller["guid"],
                              "joystick_index": controller["index"],
                              "gamepad_type": controller["type"]})
    else:
        print("No gamepad found; connect it before launching for controller play.", flush=True)
    saves = base / "saves"
    saves.mkdir(exist_ok=True)
    game_name = "chocolate-doom-setup" if args.setup else "chocolate-doom"
    game = str(base / "native/bin" / game_name) if native else "/app/bin/" + game_name
    iwad = str(base / "native/data/doom1.wad") if native else "/app/extra/doom/doom1.wad"
    command = [game, "-iwad", iwad,
               "-config", str(default), "-extraconfig", str(extra),
               "-savedir", str(saves)]
    if not args.setup:
        command += ["-fullscreen", "-display", str(display["index"])]
        if args.mute:
            command.append("-nosound")
    os.execv(game, command)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, OSError, ValueError, KeyError) as error:
        print(f"DOOM Faceplate: {error}", file=sys.stderr)
        # A desktop launch has no terminal; show an actionable error there too.
        if os.environ.get("FLATPAK_ID") == APP and "--check" not in sys.argv:
            subprocess.run(["zenity", "--error", "--title=DOOM Faceplate", "--text=" + str(error)],
                           check=False)
        elif "--check" not in sys.argv and (os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")):
            subprocess.run(["kdialog", "--error", str(error), "--title", "DOOM Faceplate"], check=False)
        sys.exit(1)
