"""CPU dictation over a private systemd socket. Audio and transcripts live in RAM."""
import json
from http.server import BaseHTTPRequestHandler
from pathlib import Path
import secrets
import socket
import socketserver
import sys
import time

import numpy as np
import sherpa_onnx

RATE = 16000
WINDOW = 512
MAX_SECONDS = 120
IDLE_SECONDS = 300
PACKET_BYTES = 2 * RATE


class Recording:
    def __init__(self, config):
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=30)
        self.tail = np.empty(0, dtype=np.float32)
        self.words = []
        self.pending = bytearray()
        self.decoded_until = 0
        self.samples = 0
        self.sequence = 0
        self.seen = time.monotonic()

    def decode_until(self, end, recognizer, *, detected):
        end = min(self.samples, end)
        count = end - self.decoded_until
        if count <= 0:
            return
        audio = np.frombuffer(self.pending[:count * 2], dtype="<i2").astype(np.float32) / 32768
        del self.pending[:count * 2]
        self.decoded_until = end
        # A manual take can contain audible speech that Silero misses. Keep it
        # through release, but avoid running ASR on silence or a lone mic click.
        if not detected and np.count_nonzero(np.abs(audio) > 0.003) < RATE * 0.06:
            return
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, audio)
        recognizer.decode_stream(stream)
        text = stream.result.text.strip()
        if text:
            self.words.append(text)

    def feed(self, pcm, recognizer, final):
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        self.samples += len(samples)
        self.pending.extend(pcm)
        # Feed complete Silero windows, even when a network packet ends mid-window.
        audio = np.concatenate((self.tail, samples))
        if final:
            audio = np.pad(audio, (0, WINDOW + RATE // 2))
        end = len(audio) - len(audio) % WINDOW
        for offset in range(0, end, WINDOW):
            self.vad.accept_waveform(audio[offset:offset + WINDOW])
        self.tail = audio[end:].copy()
        if final:
            self.vad.flush()
        while not self.vad.empty():
            segment = self.vad.front
            self.decode_until(segment.start + len(segment.samples), recognizer, detected=True)
            self.vad.pop()
        if final or self.samples - self.decoded_until >= RATE * 20:
            self.decode_until(self.samples, recognizer, detected=False)
        return " ".join(self.words)


class Dictation:
    def __init__(self, models):
        self.recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(models / "encoder-model.int8.onnx"), decoder=str(models / "decoder.int8.onnx"),
            joiner=str(models / "joiner.int8.onnx"), tokens=str(models / "vocab.txt"),
            model_type="nemo_transducer", num_threads=2, provider="cpu",
        )
        self.config = sherpa_onnx.VadModelConfig()
        self.config.silero_vad.model = str(models / "silero_vad.onnx")
        self.config.silero_vad.min_silence_duration = 0.45
        self.config.silero_vad.min_speech_duration = 0.16
        self.config.silero_vad.max_speech_duration = 12
        self.config.sample_rate = RATE
        self.recordings = {}
        self.last_activity = time.monotonic()

    def expire(self):
        now = time.monotonic()
        for key in [k for k, rec in self.recordings.items() if now - rec.seen > 45]:
            del self.recordings[key]

    def request(self, action, key, seq, pcm):
        self.expire()
        if action == "start" and not pcm:
            if len(self.recordings) >= 8:
                return 429, {"error": "Too many active microphones"}
            key = secrets.token_urlsafe(32)
            self.recordings[key] = Recording(self.config)
            self.last_activity = time.monotonic()
            return 200, {"session": key}
        rec = self.recordings.get(key)
        if rec is None:
            return 410, {"error": "Recording expired"}
        if action == "cancel":
            del self.recordings[key]
            return 200, {}
        if action not in ("audio", "finish") or len(pcm) % 2:
            return 400, {"error": "Invalid audio packet"}
        if seq != str(rec.sequence):
            return 409, {"error": "Unexpected packet sequence"}
        if rec.samples + len(pcm) // 2 > (MAX_SECONDS + 1) * RATE:
            del self.recordings[key]
            return 413, {"error": "Recording too long"}
        final = action == "finish"
        try:
            text = rec.feed(pcm, self.recognizer, final)
        except Exception:
            del self.recordings[key]
            raise
        rec.seen = self.last_activity = time.monotonic()
        rec.sequence += 1
        if final:
            del self.recordings[key]
        return 200, {"text": text}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        self.connection.settimeout(10)
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 <= length <= PACKET_BYTES:
            self.send_error(413)
            return
        audio = self.rfile.read(length)
        if len(audio) != length:
            self.send_error(400)
            return
        try:
            status, result = self.server.dictation.request(
                self.path.lstrip("/"), self.headers.get("X-Recording"),
                self.headers.get("X-Sequence"), audio,
            )
        except Exception as error:
            print(f"Transcription failed ({type(error).__name__})", file=sys.stderr, flush=True)
            status, result = 500, {"error": "Local transcription failed"}
        payload = json.dumps(result).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass


def main():
    # systemd keeps the listening descriptor open across idle worker exits.
    with socketserver.UnixStreamServer("", Handler, bind_and_activate=False) as server:
        server.socket.close()
        server.socket = socket.socket(fileno=3)
        server.dictation = Dictation(Path(sys.argv[1]))
        server.timeout = 1
        while time.monotonic() - server.dictation.last_activity < IDLE_SECONDS:
            server.handle_request()
            server.dictation.expire()


if __name__ == "__main__":
    main()
