import base64
import concurrent.futures
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from sm_manager import frame_capture
from sm_manager.frame_capture import capture_target, capture_once, publish, PNG, MAX_IMAGE
from sm_manager.night_mode import ControlError
from sm_manager.server import read_faceplate_frame


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.frame = Path(self.temp.name) / 'frame.json'
        self.config = {'faceplate_capture': True, 'faceplate_frame_path': str(self.frame)}

    def test_requests_share_five_second_limit_across_windows_and_server_instances(self):
        with patch.object(frame_capture, 'capture_once') as capture, \
             patch.object(frame_capture.time, 'monotonic', return_value=10) as clock:
            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                list(pool.map(frame_capture.capture_requested, [dict(self.config) for _ in range(8)]))
            capture.assert_called_once()
            clock.return_value = 14
            frame_capture.capture_requested(self.config)
            capture.assert_called_once()
            clock.return_value = 15
            frame_capture.capture_requested(self.config)
            self.assertEqual(capture.call_count, 2)

    def test_slightly_early_poll_waits_for_next_frame(self):
        with patch.object(frame_capture, 'capture_once') as capture, \
             patch.object(frame_capture.time, 'monotonic', return_value=10) as clock, \
             patch.object(frame_capture.time, 'sleep') as sleep:
            frame_capture.capture_requested(self.config)
            clock.return_value = 14.99

            def advance(delay):
                self.assertAlmostEqual(delay, .01)
                self.assertEqual(capture.call_count, 1)
                clock.return_value += delay

            sleep.side_effect = advance
            frame_capture.capture_requested(self.config)
            sleep.assert_called_once()
            self.assertEqual(capture.call_count, 2)
            self.assertEqual(float(self.frame.with_suffix('.capture.lock').read_text()), 15)
            frame_capture.capture_requested(self.config)
            self.assertEqual(capture.call_count, 2)

    def test_disabled_capture_and_failed_attempts_do_not_spin(self):
        with patch.object(frame_capture, 'capture_once', side_effect=frame_capture.ControlError('asleep')) as capture, \
             patch.object(frame_capture.time, 'monotonic', return_value=10):
            frame_capture.capture_requested({**self.config, 'faceplate_capture': False})
            capture.assert_not_called()
            frame_capture.capture_requested(self.config)
            frame_capture.capture_requested(self.config)
            capture.assert_called_once()

    def test_clock_restart_does_not_keep_an_old_throttle(self):
        with patch.object(frame_capture, 'capture_once') as capture, \
             patch.object(frame_capture.time, 'monotonic', return_value=100) as clock:
            frame_capture.capture_requested(self.config)
            clock.return_value = 1
            frame_capture.capture_requested(self.config)
            self.assertEqual(capture.call_count, 2)

    def test_only_latest_frame_is_published(self):
        first = frame_capture.PNG + b'first' * 8
        second = frame_capture.PNG + b'second' * 8
        frame_capture.publish(self.frame, first)
        frame_capture.publish(self.frame, second)
        self.assertEqual(list(self.frame.parent.iterdir()), [self.frame])
        self.assertEqual(frame_capture.base64.b64decode(json.loads(self.frame.read_text())['image'].split(',', 1)[1]), second)


class CaptureBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.target = {'name': 'HDMI-A-1', 'fingerprint': 'a' * 64, 'night_mode': False}
        self.session = {'id': '42', 'uid': 1000, 'mode': 'desktop'}
        self.controller = Mock()
        self.controller.inspect.return_value = (self.target, [self.target], self.session, None)

    def test_only_paired_awake_desktop_display_can_be_captured(self):
        self.assertEqual(capture_target(self.controller), (self.target, self.session))
        for displays, session, reason, asleep in (
            ([self.target, {'name': 'DP-1'}], self.session, None, False),
            ([self.target], {**self.session, 'mode': 'gaming'}, None, False),
            ([self.target], self.session, 'Paired display is missing.', False),
            ([self.target], self.session, None, True),
        ):
            with self.subTest(displays=displays, session=session, reason=reason, asleep=asleep):
                self.controller.inspect.return_value = ({**self.target, 'night_mode': asleep}, displays, session, reason)
                with self.assertRaises(ControlError):
                    capture_target(self.controller)

    def test_publish_is_private_and_matches_existing_api(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'frame.json'
            png = PNG + bytes(25)
            publish(path, png)
            result = read_faceplate_frame(path)
            self.assertEqual(result['display'], 'SCR-SM1')
            self.assertEqual(base64.b64decode(result['image'].split(',', 1)[1]), png)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_invalid_or_oversized_capture_keeps_last_frame(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'frame.json'
            path.write_text('last good frame')
            for image in (b'', PNG, b'not png' + bytes(40), PNG + bytes(MAX_IMAGE)):
                with self.assertRaises(ControlError):
                    publish(path, image)
                self.assertEqual(path.read_text(), 'last good frame')

    @patch('sm_manager.frame_capture.publish')
    @patch('sm_manager.frame_capture.subprocess.run')
    @patch('sm_manager.frame_capture.Faceplate')
    def test_session_change_discards_capture(self, controller_class, run, publish_frame):
        controller_class.return_value = self.controller
        self.controller.inspect.side_effect = [
            (self.target, [self.target], self.session, None),
            (self.target, [self.target], {**self.session, 'id': '43'}, None),
        ]
        run.return_value = Mock(returncode=0, stdout=PNG + bytes(25))
        with self.assertRaises(ControlError):
            capture_once({})
        publish_frame.assert_not_called()


