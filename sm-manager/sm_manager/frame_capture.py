"""Capture a directly connected faceplate in Plasma, using its paired identity."""
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from .night_mode import ControlError, Faceplate

PNG = b"\x89PNG\r\n\x1a\n"
MAX_IMAGE = 2 * 1024 * 1024


def capture_target(controller):
    target, displays, session, reason = controller.inspect()
    if reason:
        raise ControlError(reason)
    if session['mode'] != 'desktop':
        raise ControlError('Capture is waiting for Plasma Desktop Mode.')
    if target['night_mode']:
        raise ControlError('Capture is paused while the faceplate is asleep.')
    # Spectacle's fullscreen CLI cannot select a named output. Never substitute
    # the current monitor (which follows the pointer) or publish another screen.
    if len(displays) != 1:
        raise ControlError('Capture requires the faceplate to be the only connected display.')
    return target, session


def capture_in_session(fingerprint, expected_session):
    controller = Faceplate({'faceplate_edid_sha256': fingerprint})
    target, session = capture_target(controller)
    if session['id'] != expected_session or session['uid'] != os.getuid():
        raise ControlError('The graphical session changed before capture.')
    extra = controller.environment(session)

    def desktop_outputs():
        value = controller.run(controller.command(session, 'kscreen-doctor', '--json', extra=extra))
        outputs = json.loads(value)['outputs']
        active = [o['name'] for o in outputs if o.get('enabled') and o.get('connected')]
        if active != [target['name']]:
            raise ControlError('The desktop output does not match the paired faceplate.')

    desktop_outputs()
    with tempfile.TemporaryDirectory(prefix='.st-faceplate-', dir=f'/run/user/{os.getuid()}') as directory:
        path = Path(directory) / 'frame.png'
        result = subprocess.run(controller.command(
            session, 'spectacle', '--background', '--nonotify', '--fullscreen', '--output', str(path), extra=[*extra, f'TMPDIR={directory}']),
            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=10, check=False)
        if result.returncode or not path.is_file():
            raise ControlError('Spectacle could not capture the faceplate.')
        with path.open('rb') as handle:
            image = handle.read(MAX_IMAGE + 1)
    desktop_outputs()
    if capture_target(controller) != (target, session):
        raise ControlError('The session or connected display changed during capture.')
    validate_image(image)
    return image


def validate_image(image):
    if not image.startswith(PNG) or not 33 <= len(image) <= MAX_IMAGE:
        raise ControlError('Capture did not produce a PNG within the frame size limit.')


def publish(path, image):
    validate_image(image)
    path = Path(path).expanduser()
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    frame = {'display': 'SCR-SM1', 'timestamp': int(time.time()),
             'image': 'data:image/png;base64,' + base64.b64encode(image).decode('ascii')}
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, prefix='.capture-', delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(frame, handle, separators=(',', ':'))
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def capture_once(config):
    controller = Faceplate(config)
    target, session = capture_target(controller)
    # The monitor owner's home can be private to that account. Pass only our
    # source over stdin to the graphical user; do not widen home permissions or
    # give that user the monitor configuration and its unrelated credentials.
    helper = Path(__file__).with_name('night_mode.py').read_text()
    worker = Path(__file__).read_text()
    script = (
        "import sys, types\n"
        "package = types.ModuleType('sm_manager')\n"
        "package.__path__ = []\n"
        "sys.modules['sm_manager'] = package\n"
        "helper = types.ModuleType('sm_manager.night_mode')\n"
        "sys.modules['sm_manager.night_mode'] = helper\n"
        f"exec(compile({helper!r}, 'night_mode.py', 'exec'), helper.__dict__)\n"
        "__package__ = 'sm_manager'\n"
        f"exec(compile({worker!r}, 'frame_capture.py', 'exec'))\n"
    )
    command = controller.command(session, sys.executable, '-', '--capture', controller.fingerprint,
                                 '--session', session['id'])
    result = subprocess.run(command, input=script.encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=20, check=False)
    if result.returncode:
        raise ControlError(result.stderr.decode(errors='replace').strip()[-500:] or 'Capture failed.')
    if capture_target(controller) != (target, session):
        raise ControlError('The session or connected display changed before publication.')
    publish(config.get('faceplate_frame_path', '~/.local/share/stapp/frame.json'), result.stdout)


def capture_requested(config):
    """Capture for a visible viewer, at most once per five seconds across servers."""
    if not config.get('faceplate_capture'):
        return
    frame = Path(config.get('faceplate_frame_path', '~/.local/share/stapp/frame.json')).expanduser()
    frame.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    # The lock is shared by production, previews and concurrent browser windows.
    # Keep its inode in place: replacing it would allow overlapping captures.
    fd = os.open(frame.with_suffix('.capture.lock'), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = time.monotonic()
        try:
            last = float(lock.read(64))
        except ValueError:
            last = float('-inf')
        elapsed = now - last
        if 0 <= elapsed < 5:
            if elapsed < 4.5:
                return
            # A five-second browser timer can arrive slightly early because of
            # network jitter. Wait briefly so it receives the next frame.
            time.sleep(5 - elapsed)
            now = time.monotonic()
        lock.seek(0)
        lock.truncate()
        lock.write(str(now))
        lock.flush()
        try:
            capture_once(config)
        except (ControlError, subprocess.SubprocessError):
            # In Gaming Mode, asleep or disconnected, keep the last known frame.
            # Pairing/session checks inside capture_once prevent another screen
            # from being substituted for the faceplate.
            return


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=Path.home() / '.config/sm-manager/config.json')
    parser.add_argument('--capture', help=argparse.SUPPRESS)
    parser.add_argument('--session', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.capture:
        try:
            sys.stdout.buffer.write(capture_in_session(args.capture, args.session))
        except (ControlError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
            print(str(error), file=sys.stderr)
            return 1
    else:
        capture_requested(json.loads(args.config.read_text()))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
