"""Read token counters from local agent histories without copying conversation content."""
import json
import sqlite3
import subprocess
import time
from contextlib import closing, contextmanager
from datetime import date, datetime
from zoneinfo import ZoneInfo

from integrations.ovis.bridge.daemon_transport import DaemonConnection

ZONE = ZoneInfo("Europe/Paris")


def parse_codex_days(payload):
    buckets = payload.get("dailyUsageBuckets") if isinstance(payload, dict) else None
    if not isinstance(buckets, list):
        raise ValueError("Missing daily Codex usage buckets")
    days = {}
    for bucket in buckets:
        day, tokens = bucket["startDate"], bucket["tokens"]
        if (date.fromisoformat(day).isoformat() != day or type(tokens) is not int
                or not 0 <= tokens < 2**63 or day in days):
            raise ValueError("Invalid or duplicate Codex usage bucket")
        days[day] = tokens
    return days


def codex_account_days(socket_path):
    """Fetch the same daily buckets as the Codex app using its signed-in local daemon."""
    connection = DaemonConnection(socket_path)
    try:
        replies = iter(connection)
        deadline = time.monotonic() + 15

        def request(number, method, params=None):
            message = {"id": number, "method": method}
            if params is not None:
                message["params"] = params
            connection.write(json.dumps(message))
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Codex usage request timed out")
                connection.socket.settimeout(remaining)
                line = next(replies, None)
                if line is None:
                    raise ConnectionError("Codex disconnected")
                reply = json.loads(line)
                if reply.get("id") == number and "method" not in reply:
                    if "error" in reply:
                        raise ValueError(f"Codex rejected {method}")
                    return reply["result"]

        request(1, "initialize", {"clientInfo": {"name": "st_token_activity", "version": "1.0"}})
        connection.write(json.dumps({"method": "initialized", "params": {}}))
        return parse_codex_days(request(2, "account/usage/read"))
    finally:
        connection.terminate()


def record(identity, timestamp, tokens):
    if type(tokens) is not int or not 0 < tokens < 2**63:
        return None
    instant = datetime.fromisoformat(timestamp)
    if instant.tzinfo is None:
        return None
    return (identity, instant.astimezone(ZONE).date().isoformat(), tokens)


def log_record(agent, line, previous, conversation):
    if agent == "codex":
        if b'"token_count"' not in line:
            return None, previous
        event = json.loads(line)
        payload = event.get("payload") or {}
        if event.get("type") != "event_msg" or payload.get("type") != "token_count":
            return None, previous
        info = payload.get("info") or {}
        total = (info.get("total_token_usage") or {}).get("total_tokens")
        if type(total) is not int or total == previous:
            return None, previous
        last = (info.get("last_token_usage") or {}).get("total_tokens")
        if last is None and total >= previous:
            last = total - previous
        timestamp = event["timestamp"]
        # A fork or archived copy can contain the very same timestamped snapshot.
        identity = f"{timestamp}/{total}/{last}"
        return record(identity, timestamp, last), total
    if agent == "claude":
        if b'"usage"' not in line:
            return None, previous
        event = json.loads(line)
        if event.get("type") != "assistant":
            return None, previous
        message = event.get("message") or {}
        usage = message.get("usage")
        if not message.get("id") or not usage:
            return None, previous
        total = sum(usage.get(key) or 0 for key in
                    ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"))
        return record(message["id"], event["timestamp"], total), previous
    if b'"input_tokens"' not in line:
        return None, previous
    step = json.loads(line)
    total = sum(step.get(key) or 0 for key in ("input_tokens", "cache_read_tokens", "output_tokens"))
    return record(agy_key(conversation, step["step_index"], step["created_at"]), step["created_at"], total), previous


def agy_key(conversation, index, timestamp):
    # The transcript rounds the step creation time to seconds.
    return f"{conversation}/{index}/{int(datetime.fromisoformat(timestamp).timestamp())}"


@contextmanager
def log_stream(path):
    if path.suffix != ".zst":
        with path.open("rb") as stream:
            yield stream
        return
    try:
        from compression import zstd  # Python 3.14+
    except ImportError:
        pass
    else:
        try:
            with zstd.open(path, "rb") as stream:
                yield stream
        except (zstd.ZstdError, EOFError) as error:
            raise OSError("Could not read compressed Codex history") from error
        return
    with subprocess.Popen(["zstd", "-qdc", "--", str(path)], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as process:
        with process.stdout as stream:
            yield stream
        if process.wait():
            raise OSError("Could not read compressed Codex history")


def read_log(agent, path, offset, previous):
    rows = []
    conversation = path.parent.parent.parent.name
    with log_stream(path) as stream:
        if offset:
            stream.seek(offset)
        for line in stream:
            if not line.endswith(b"\n"):
                break  # An active writer will finish this record on the next pass.
            offset += len(line)
            try:
                row, previous = log_record(agent, line, previous, conversation)
            except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
                continue
            if row:
                rows.append(row)
    return rows, offset, previous


def varint(data, pos):
    value = 0
    for shift in range(0, 70, 7):
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, pos
    raise ValueError("Invalid protobuf integer")


def proto_fields(data):
    """Antigravity stores each step's timestamp and model usage in a protobuf blob."""
    fields = {}
    pos = 0
    while pos < len(data):
        tag, pos = varint(data, pos)
        number, wire = divmod(tag, 8)
        if wire == 0:
            value, pos = varint(data, pos)
        elif wire == 2:
            length, pos = varint(data, pos)
            value = data[pos:pos + length]
            pos += length
        elif wire in (1, 5):
            pos += 8 if wire == 1 else 4
            continue
        else:
            raise ValueError("Unsupported protobuf field")
        if pos > len(data):
            raise ValueError("Truncated protobuf field")
        fields[number] = value
    return fields


def database_steps(path):
    # The DB also has spent generations omitted from the rendered transcript.
    rows = []
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        for index, blob in db.execute("SELECT idx,metadata FROM steps WHERE metadata IS NOT NULL"):
            metadata = proto_fields(blob)
            if 9 not in metadata:
                continue
            counters = proto_fields(metadata[9])
            total = sum(counters.get(field, 0) for field in (2, 5, 3))  # input, cache read, output
            seconds = proto_fields(metadata[1])[1]
            timestamp = datetime.fromtimestamp(seconds, ZONE).isoformat()
            row = record(agy_key(path.stem, index, timestamp), timestamp, total)
            if row:
                rows.append(row)
    return rows


def sources(codex, claude, antigravity, codex_imports):
    for path in codex_imports.glob("*.json"):
        yield "Codex export", path
    for directory in ("sessions", "archived_sessions"):
        for path in (codex / directory).rglob("*.jsonl*"):
            if path.name.endswith((".jsonl", ".jsonl.zst")):
                yield "codex", path
    for path in (claude / "projects").rglob("*.jsonl"):
        yield "claude", path
    for path in (antigravity / "brain").glob("*/.system_generated/logs/transcript_full.jsonl"):
        yield "antigravity", path
    for path in (antigravity / "conversations").glob("*.db"):
        yield "antigravity", path
