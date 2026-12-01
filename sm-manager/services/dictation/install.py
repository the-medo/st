#!/usr/bin/env python3
"""Install the private socket-activated Fluid Speech Pro worker for S.T. Agents."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request

REVISION = "fa588e9f87f1b9ad0ca2e2d8f7eaf84dc3803581"
MODEL = f"https://huggingface.co/FluidVoice-Labs/fluid-speech-pro-onnx/resolve/{REVISION}/"
FILES = {
    "encoder-model.int8.onnx": "07ad77459bd3bb165c2c53e978ed1dfd64c6e129b18af2ec5ee38343be1d4451",
    "encoder-model.int8.onnx.data": "d2f8bfbb1fa399f207cde85aa3fabee0d67f6730cb31cbf31832c10de69f9c3c",
    "decoder.int8.onnx": "0bd3e225124a8a90373e500f62516270fd85fdf42237aa569489b232d21cac08",
    "decoder.int8.onnx.data": "632c3cbf59d3e52d2f7f4dda3bf8e28c045f7a3bb3dbef0f44529ba63926efaa",
    "joiner.int8.onnx": "c0e995b659ed5e15fc0c38408ee56cd9a03e6d3329f304c32b9d5017c8cdd381",
    "joiner.int8.onnx.data": "7473427ab99417fae8cf7025ba11507cb5dcc223194bae2f79064dde0936d0af",
    "vocab.txt": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
    "LICENSE": "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    "NOTICE": "fb46bca8b337792a755ec6c77e0e33ebd27d181f46540e4b88382d179942625c",
}
VAD = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def download(url, path, digest):
    if path.exists() and checksum(path) == digest:
        return
    print(f"Downloading {path.name}", flush=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        temporary = Path(out.name)
    try:
        with urllib.request.urlopen(url, timeout=90) as source, temporary.open("wb") as out:
            shutil.copyfileobj(source, out)
        if checksum(temporary) != digest:
            raise ValueError(f"Checksum mismatch for {path.name}")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    os.umask(0o077)
    root = Path.home() / ".local/share/st-agents-dictation"
    models = root / REVISION
    models.mkdir(parents=True, exist_ok=True)
    for name, digest in FILES.items():
        download(MODEL + name, models / name, digest)
    download(VAD, models / "silero_vad.onnx", "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6")
    subprocess.run([sys.executable, "-m", "venv", root / "venv"], check=True)
    python = root / "venv/bin/python"
    subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:", "sherpa-onnx==2.0.1", "numpy==2.5.5"], check=True)
    worker = root / "worker.py"
    shutil.copyfile(Path(__file__).with_name("worker.py"), worker.with_suffix(".new"))
    worker.with_suffix(".new").replace(worker)
    units = Path.home() / ".config/systemd/user"
    units.mkdir(parents=True, exist_ok=True)
    (units / "st-agents-dictation.socket").write_text("""[Unit]
Description=S.T. local Agents dictation socket
[Socket]
ListenStream=%t/st-agents-dictation.sock
SocketMode=0600
RemoveOnStop=yes
[Install]
WantedBy=sockets.target
""")
    (units / "st-agents-dictation.service").write_text(f"""[Unit]
Description=S.T. local Agents dictation (Fluid Speech Pro by FluidVoice)
Requires=st-agents-dictation.socket
[Service]
ExecStart="%h/.local/share/st-agents-dictation/venv/bin/python" "%h/.local/share/st-agents-dictation/worker.py" "%h/.local/share/st-agents-dictation/{REVISION}"
Nice=8
UMask=0077
NoNewPrivileges=yes
""")
    subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "--user", "enable", "--now", "st-agents-dictation.socket"], check=True)


if __name__ == "__main__":
    main()
