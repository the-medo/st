"""Read the owner's Rohlík MCP connection through a short-lived, model-free Codex session."""

import contextlib
import json
import queue
import shutil
import subprocess
import threading
import time
from pathlib import Path


class ImportFailure(Exception):
    pass


class Rohlik:
    def __init__(self, binary=None):
        self.binary = (
            binary or shutil.which("codex") or str(Path.home() / ".local/bin/codex")
        )
        self.sequence = 0

    def __enter__(self):
        try:
            self.process = subprocess.Popen(
                [
                    self.binary,
                    "-c",
                    'mcp_servers.rohlik.url="https://mcp.rohlik.cz/mcp"',
                    "-c",
                    "mcp_servers.rohlik.enabled=true",
                    "app-server",
                    "--listen",
                    "stdio://",
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                cwd=Path.home(),
                start_new_session=True,
            )
        except OSError as exc:
            raise ImportFailure(
                "The console needs the Codex CLI to connect to Rohlík."
            ) from exc
        self.responses = queue.Queue()

        def read():
            try:
                for line in self.process.stdout:
                    self.responses.put(json.loads(line))
            finally:
                self.responses.put(None)

        threading.Thread(target=read, daemon=True).start()
        try:
            self.rpc(
                "initialize",
                {
                    "clientInfo": {"name": "st-shopping", "version": "1"},
                    "capabilities": {"experimentalApi": True},
                },
            )
            self.send({"method": "initialized"})
            result = self.rpc(
                "thread/start",
                {
                    "ephemeral": True,
                    "approvalPolicy": "never",
                    "sandbox": "read-only",
                    "cwd": str(Path.home()),
                },
            )
            self.thread_id = result["thread"]["id"]
        except BaseException:
            self.close()
            raise
        return self

    def send(self, message):
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()

    def rpc(self, method, params):
        self.sequence += 1
        self.send({"id": self.sequence, "method": method, "params": params})
        deadline = time.monotonic() + 150
        while time.monotonic() < deadline:
            try:
                response = self.responses.get(
                    timeout=max(0.01, deadline - time.monotonic())
                )
            except queue.Empty:
                break
            if response is None:
                raise ImportFailure(
                    "The Rohlík connection closed before the import finished."
                )
            if "method" in response:
                if "id" in response:
                    self.send(
                        {
                            "id": response["id"],
                            "error": {
                                "code": -32601,
                                "message": "Interactive requests are unavailable",
                            },
                        }
                    )
                continue
            if response.get("id") != self.sequence:
                continue
            if "error" in response:
                raise ImportFailure(
                    "Rohlík connection unavailable. Check the console account’s Codex MCP login."
                )
            return response["result"]
        raise ImportFailure("Rohlík timed out. Retry the import.")

    def call(self, tool, **arguments):
        arguments["context"] = (
            "Read shopping history for the owner's private shopping statistics."
        )
        result = self.rpc(
            "mcpServer/tool/call",
            {
                "threadId": self.thread_id,
                "server": "rohlik",
                "tool": tool,
                "arguments": arguments,
            },
        )
        if result.get("isError"):
            raise ImportFailure(
                "Rohlík could not complete the request. Check the MCP connection and retry."
            )
        data = result.get("structuredContent") or json.loads(
            next(i["text"] for i in result["content"] if i["type"] == "text")
        )
        data = data.get("result", data)
        if data.get("success") is False or data.get("error_code"):
            raise ImportFailure(
                "Rohlík declined the history request. Check the MCP login and retry."
            )
        return data

    def close(self):
        with contextlib.suppress(ProcessLookupError):
            self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()

    def __exit__(self, *_):
        self.close()
