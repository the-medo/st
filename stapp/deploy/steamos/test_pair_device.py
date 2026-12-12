"""pair-device writes one restricted authorized_keys line per device, in a throwaway HOME."""

import base64
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().with_name("pair-device")


def public_key(fill):
    blob = b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20" + bytes([fill]) * 32
    return base64.b64encode(blob).decode()


KEYS = {"tv": public_key(1), "room": public_key(2)}


class PairDevice(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.binary = self.home / ".local/lib/stapp/stctl"
        self.binary.parent.mkdir(parents=True)
        self.binary.touch()
        self.authorized = self.home / ".ssh/authorized_keys"

    def pair(self, device, key):
        public = self.home / f"{device}.pub"
        public.write_text(f"ssh-ed25519 {KEYS[key]} st-{key}\n")
        return subprocess.run([sys.executable, SCRIPT, device, public], capture_output=True, text=True,
                              env=dict(os.environ, HOME=str(self.home)), timeout=10)

    def line(self, device, options):
        return f'{options}command="{self.binary} --device {device} bridge" ssh-ed25519 {KEYS[device]} stapp-{device}'

    def test_the_tv_may_tunnel_only_to_audiobookshelf(self):
        self.assertEqual(self.pair("tv", "tv").stdout.strip(), "Paired tv")
        self.assertEqual(self.authorized.read_text().splitlines(), [
            self.line("tv", 'restrict,port-forwarding,permitopen="127.0.0.1:13378",'),
        ])
        self.assertEqual(stat.S_IMODE(self.authorized.stat().st_mode), 0o600)
        self.assertEqual(self.pair("tv", "tv").stdout.strip(), "Device already paired")

    def test_other_devices_keep_their_plain_line(self):
        self.pair("room", "room")
        self.assertEqual(self.authorized.read_text().splitlines(), [self.line("room", "restrict,")])

    def test_an_older_tv_line_is_upgraded_in_place(self):
        self.authorized.parent.mkdir(mode=0o700)
        old = self.line("tv", "restrict,")
        self.authorized.write_text(f"ssh-ed25519 AAAAother someone\n{old}\n" + self.line("room", "restrict,") + "\n")
        self.authorized.chmod(0o600)
        result = self.pair("tv", "tv")
        self.assertEqual(result.stdout.strip(), "Updated tv", result.stderr)
        self.assertEqual(self.authorized.read_text().splitlines(), [
            "ssh-ed25519 AAAAother someone",
            self.line("tv", 'restrict,port-forwarding,permitopen="127.0.0.1:13378",'),
            self.line("room", "restrict,"),
        ])
        self.assertEqual(stat.S_IMODE(self.authorized.stat().st_mode), 0o600)
        self.assertEqual(list(self.authorized.parent.iterdir()), [self.authorized])

    def test_a_key_of_another_device_is_refused(self):
        self.pair("room", "room")
        before = self.authorized.read_text()
        result = self.pair("tv", "room")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Use a dedicated device key", result.stderr)
        self.assertEqual(self.authorized.read_text(), before)


if __name__ == "__main__":
    unittest.main()
