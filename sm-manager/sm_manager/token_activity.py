"""Durable token activity for the Agents calendar, independent of sample retention."""
import hashlib
import json
import logging
import os
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

from .token_sources import ZONE, codex_account_days, database_steps, parse_codex_days, read_log, sources

SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_token_events (
    agent TEXT NOT NULL, event TEXT NOT NULL, day TEXT NOT NULL, tokens INTEGER NOT NULL,
    PRIMARY KEY (agent,event)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS agent_token_days ON agent_token_events(day,agent,tokens);
CREATE TABLE IF NOT EXISTS agent_token_files (
    path TEXT PRIMARY KEY, inode INTEGER, size INTEGER, modified INTEGER,
    marker TEXT, offset INTEGER, previous INTEGER
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS codex_account_days (
    day TEXT PRIMARY KEY, tokens INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS codex_imported_days (
    account TEXT NOT NULL, day TEXT NOT NULL, tokens INTEGER NOT NULL,
    PRIMARY KEY (account,day)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS agent_token_sync (id INTEGER PRIMARY KEY, finished INTEGER);
"""

UPSERT = """INSERT INTO agent_token_events VALUES (?,?,?,?)
    ON CONFLICT(agent,event) DO UPDATE SET
        day=MIN(day,excluded.day), tokens=MAX(tokens,excluded.tokens)
    WHERE day>excluded.day OR tokens<excluded.tokens"""


def log_marker(path, offset):
    # A rewritten log can grow past the old offset without changing its inode.
    start = max(0, offset - 256)
    with path.open("rb") as stream:
        stream.seek(start)
        return hashlib.sha256(stream.read(offset - start)).hexdigest()


class TokenActivity:
    def __init__(self, config):
        self.database = Path(config["data_dir"]) / "history.sqlite"
        self.database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.roots = (Path(config["codex_home"]),
                      Path(config.get("claude_home") or os.getenv("CLAUDE_CONFIG_DIR") or Path.home() / ".claude"),
                      Path(config.get("antigravity_home") or os.getenv("ANTIGRAVITY_APP_DATA_DIR") or
                           Path.home() / ".gemini/antigravity-cli"),
                      Path(config["codex_usage_import_dir"]).expanduser())
        self.codex_socket = os.getenv("ST_OVIS_CODEX_SOCKET") or self.roots[0] / "app-server-control/app-server-control.sock"
        self.stop = threading.Event()
        self.errors = []
        self.scanning = True
        with closing(sqlite3.connect(self.database)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript(SCHEMA)

    def import_file(self, db, agent, path, stat):
        marker = ""
        if path.suffix == ".db":
            try:
                log = Path(str(path) + "-wal").stat()
                marker = f"{log.st_ino}/{log.st_size}/{log.st_mtime_ns}"
            except FileNotFoundError:
                pass
        signature = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
        cursor = db.execute("SELECT inode,size,modified,marker,offset,previous FROM agent_token_files WHERE path=?",
                            (str(path),)).fetchone()
        if cursor and cursor[:3] == signature and (path.suffix != ".db" or marker == cursor[3]):
            return
        # Counters and their cursor advance atomically. Replaying a rotated or
        # truncated file is safe, and removing a source never erases history.
        offset = previous = 0
        with db:
            if agent == "Codex export":
                with path.open(encoding="utf-8") as stream:
                    days = parse_codex_days(json.load(stream))
                db.executemany("""INSERT INTO codex_imported_days VALUES (?,?,?)
                    ON CONFLICT(account,day) DO UPDATE SET tokens=excluded.tokens""",
                    ((path.stem, day, tokens) for day, tokens in days.items()))
            else:
                if path.suffix == ".db":
                    rows = database_steps(path)
                else:
                    if (cursor and path.suffix == ".jsonl" and cursor[0] == stat.st_ino
                            and stat.st_size > cursor[1] and cursor[3] == log_marker(path, cursor[4])):
                        offset, previous = cursor[4:]
                    rows, offset, previous = read_log(agent, path, offset, previous)
                    if path.suffix == ".jsonl":
                        marker = log_marker(path, offset)
                db.executemany(UPSERT, ((agent, *row) for row in rows))
            db.execute("INSERT OR REPLACE INTO agent_token_files VALUES (?,?,?,?,?,?,?)",
                       (str(path), *signature, marker, offset, previous))

    def sync(self):
        failures = set()
        self.scanning = True
        try:
            files = []
            for agent, path in sources(*self.roots):
                try:
                    files.append((agent, path, path.stat()))
                except FileNotFoundError:
                    continue
            with closing(sqlite3.connect(self.database, timeout=10)) as db:
                for agent, path, stat in sorted(files, key=lambda item: -item[2].st_mtime_ns):
                    if self.stop.is_set():
                        return
                    try:
                        self.import_file(db, agent, path, stat)
                    except (OSError, sqlite3.Error, ValueError, IndexError, TypeError, KeyError, OverflowError):
                        logging.warning("Could not index a %s token history file", agent, exc_info=True)
                        failures.add(agent)
                try:
                    account_days = codex_account_days(self.codex_socket)
                except (OSError, EOFError, ValueError, KeyError, TypeError):
                    failures.add("Codex account")
                    logging.warning("Could not refresh Codex account token history", exc_info=True)
                else:
                    with db:
                        db.executemany("""INSERT INTO codex_account_days VALUES (?,?)
                            ON CONFLICT(day) DO UPDATE SET tokens=excluded.tokens WHERE tokens<>excluded.tokens""",
                            account_days.items())
                with db:
                    db.execute("INSERT OR REPLACE INTO agent_token_sync VALUES (1,?)", (int(time.time()),))
        finally:
            self.errors = sorted(failures)
            self.scanning = False

    def run(self):
        while not self.stop.is_set():
            try:
                self.sync()
            except (OSError, sqlite3.Error):
                self.errors = ["history"]
                logging.exception("Could not refresh token activity")
            self.stop.wait(60 * 60)

    def report(self):
        today = datetime.now(ZONE).date().isoformat()
        with closing(sqlite3.connect(self.database, timeout=3)) as db:
            db.execute("BEGIN")
            days = {}
            for day, agent, total in db.execute("""
                    SELECT day, agent, SUM(tokens) FROM agent_token_events WHERE day<=?
                    GROUP BY day,agent ORDER BY day""", (today,)):
                days.setdefault(day, {})[agent] = total
            primary = dict(db.execute("SELECT day,tokens FROM codex_account_days WHERE day<=? AND tokens>0", (today,)))
            for day, tokens in primary.items():
                days.setdefault(day, {}).setdefault("codex", tokens)
            # Local rollouts have no account ID and can already contain either account's usage.
            # For dates covered by another account, use the accounts' published daily totals.
            for day, tokens in db.execute("""SELECT day,SUM(tokens) FROM codex_imported_days
                    WHERE day<=? GROUP BY day HAVING SUM(tokens)>0""", (today,)):
                days.setdefault(day, {})["codex"] = primary.get(day, 0) + tokens
            sync = db.execute("SELECT finished FROM agent_token_sync WHERE id=1").fetchone()
        return {"days": dict(sorted(days.items())), "today": today, "timezone": ZONE.key,
                "updated_at": sync[0] if sync else None, "indexing": self.scanning, "errors": self.errors}
