"""Opt-in real-time Linux room conversation test with a private PipeWire null sink.

Run from stapp after the release build and Fluid installation. Only synthetic
speech is played, captured and submitted to the temporary coordinator.
"""

import array
from contextlib import closing
import math
import json
import os
import sqlite3
import subprocess
import time
import unittest

import integration
from integration import root


def wait(check, timeout=16):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = check()
        if value:
            return value
        time.sleep(0.06)
    raise AssertionError(f"Timed out waiting for {check}")


def cue_counts(raw):
    # Detect each two-note contour in the room speaker monitor, including order.
    # A single frequency in synthesized speech is insufficient to count a cue.
    samples = array.array("h", raw)
    size = 160  # 20 ms at 8 kHz
    frequencies = (560, 890, 745, 405)
    bases = [
        [
            complex(math.cos(2 * math.pi * f * i / 8000), math.sin(2 * math.pi * f * i / 8000))
            for i in range(size)
        ]
        for f in frequencies
    ]
    tones = []
    for pos in range(0, len(samples) - size, size):
        frame = samples[pos : pos + size]
        energy = sum(x * x for x in frame)
        if energy < size * 50**2:
            tones.append(None)
            continue
        scores = [
            2 * abs(sum(x * b for x, b in zip(frame, basis))) ** 2 / (size * energy)
            for basis in bases
        ]
        tones.append(scores.index(max(scores)) if max(scores) > 0.62 else None)

    def pairs(first, second):
        count = 0
        last = -20
        for i, tone in enumerate(tones):
            if tone == first and i - last > 14 and second in tones[i + 4 : i + 8]:
                count += 1
                last = i
        return count

    return pairs(0, 1), pairs(2, 3)


class RoomConversation(unittest.TestCase):
    def test_room_playback_and_reply(self):
        server = integration.isolated_room(
            self,
            {
                "Should I include tomorrow?": "continue",
                "Would you like the full list?": "continue",
                "Anything else?": "close",
            },
        )
        rpc = server.rpc
        state = server.data / "voice"
        binary = root / "target/release/st-voice"
        sink = f"st_conversation_test_{os.getpid()}"
        module = subprocess.check_output(
            ["pactl", "load-module", "module-null-sink", "sink_name=" + sink, "rate=48000"],
            text=True,
        ).strip()
        self.addCleanup(subprocess.run, ["pactl", "unload-module", module], check=True)
        conf = server.data / "alsa.conf"
        conf.write_text(f'''</usr/share/alsa/alsa.conf>
pcm.fixture_mic {{ type pulse device "{sink}.monitor" hint {{ show on description "Test input" }} }}
pcm.fixture_speaker {{ type pulse device "{sink}" hint {{ show on description "Test output" }} }}
''')
        env = dict(
            os.environ,
            STAPP_DATA=str(server.data),
            STAPP_CLIENT_STATE=str(state),
            ALSA_CONFIG_PATH=str(conf),
            STAPP_EARCONS="1",
            STAPP_TTS_NOISE_SCALE="0.0001",
            STAPP_TTS_NOISE_SCALE_W="0.0001",
        )
        env.pop("STAPP_SSH", None)
        files = {}
        for words in ("No.", "No thanks.", "Yes."):
            path = server.data / (words + ".wav")
            subprocess.run([binary, "--synthesize", words, "--output", path], env=env, check=True)
            files[words] = path

        recording = server.data / "speaker.pcm"
        file = recording.open("wb")
        self.addCleanup(file.close)
        monitor = subprocess.Popen(
            [
                "parec",
                "--raw",
                "--device=" + sink + ".monitor",
                "--format=s16le",
                "--rate=8000",
                "--latency-msec=40",
                "--channels=1",
            ],
            stdout=file,
        )
        self.addCleanup(
            lambda: (monitor.terminate(), monitor.wait()) if monitor.poll() is None else None
        )

        with (server.data / "audio.log").open("w") as log:
            proc = subprocess.Popen(
                [
                    binary,
                    "--device",
                    "room",
                    "--mic",
                    "fixture_mic",
                    "--speaker",
                    "fixture_speaker",
                ],
                env=env,
                stdout=log,
                stderr=log,
            )
            self.addCleanup(
                lambda: (proc.terminate(), proc.wait()) if proc.poll() is None else None
            )

            def stage(name):
                def current():
                    self.assertIsNone(proc.poll())
                    for f in ("capture-error.txt", "speech-error.txt", "submission-error.txt"):
                        if (state / f).exists():
                            raise AssertionError((state / f).read_text())
                    status = state / "status.json"
                    return status.exists() and json.loads(status.read_text())["state"] == name

                return wait(current)

            def speech(words):
                subprocess.run(["paplay", "--device=" + sink, str(files[words])], check=True)

            def emit(job, kind, words, mode):
                rpc(
                    {
                        "op": "worker_event",
                        "id": job["id"],
                        "claim": job["claim"],
                        "kind": kind,
                        "text": words,
                        "payload": {"speech_text": words, "reply_mode": mode},
                    },
                    "owner",
                )

            def pending_answer(job):
                return rpc(
                    {"op": "worker_event", "id": job["id"], "claim": job["claim"], "kind": "poll"},
                    "owner",
                )

            stage("idle")
            server.ask("room", "Check the synthetic list", voice=True)
            first = rpc({"op": "claim_job"}, "owner")
            server.event(first, "thread", "synthetic-room-thread")
            emit(first, "question", "Should I include tomorrow?", "answer")
            stage("listening")
            speech("No.")
            answer = wait(lambda: pending_answer(first))
            self.assertIn("no", answer.casefold())
            emit(first, "completed", "Would you like the full list?", "follow_up")
            stage("listening")
            speech("Yes.")
            next_job = wait(lambda: rpc({"op": "claim_job"}, "owner"))
            self.assertEqual(next_job["thread"], "synthetic-room-thread")
            self.assertIn("yes", next_job["text"].casefold())
            emit(next_job, "completed", "Anything else?", "anything_else")
            stage("listening")
            speech("No thanks.")
            stage("idle")
            with closing(sqlite3.connect(server.data / "stapp.sqlite")) as db:
                self.assertEqual(db.execute("select count(*) from jobs").fetchone()[0], 2)

            server.ask("room", "Another synthetic request", voice=True)
            last = rpc({"op": "claim_job"}, "owner")
            emit(last, "question", "Which list?", "answer")
            stage("listening")
            opened = time.monotonic()
            stage("idle")
            self.assertGreater(time.monotonic() - opened, 3)
            self.assertLess(time.monotonic() - opened, 10)
            self.assertIsNone(pending_answer(last))
            rpc({"op": "answer", "id": last["id"], "text": "Groceries."}, "room")
            emit(last, "completed", "The list is ready.", "closed")
            # Wait through playback and its trailing chirp before stopping the monitor.
            wait(lambda: (state / "speaking").exists())
            wait(lambda: not (state / "speaking").exists())
            # Let the monitor deliver its buffered output, including the final chirp.
            end_bytes = recording.stat().st_size + 4000  # 250 ms of 8 kHz mono s16
            wait(lambda: recording.stat().st_size >= end_bytes, timeout=4)
            (state / "quit").touch()
            proc.wait(timeout=6)
            monitor.terminate()
            monitor.wait()
            file.close()
            calls = [
                json.loads(line)
                for line in (server.data / "clef-requests.jsonl").read_text().splitlines()
            ]
            self.assertEqual(
                [call["mode"] for call in calls], ["answer", "follow_up", "anything_else"]
            )
            self.assertEqual(calls[0]["reply"], answer)
            self.assertEqual(calls[1]["reply"], next_job["text"])
            self.assertRegex(calls[2]["reply"].casefold(), r"\bno\W+thanks\b")
            rising, falling = cue_counts(recording.read_bytes())
            self.assertEqual(rising, 4)
            self.assertEqual(falling, 3)


if __name__ == "__main__":
    unittest.main()
