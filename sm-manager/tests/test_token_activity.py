import json
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from sm_manager.token_activity import TokenActivity


class TokenHistoryTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.config = {key: root / key for key in ("data_dir", "codex_home", "claude_home", "antigravity_home",
                                                   "codex_usage_import_dir")}
        account = patch("sm_manager.token_activity.codex_account_days", return_value={})
        self.account_days = account.start()
        self.addCleanup(account.stop)
        self.history = TokenActivity(self.config)
        self.timestamp = "2026-03-29T22:30:00Z"  # March 30 after the Paris spring clock change.

    def file(self, home, path):
        target = self.config[home] / path
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    def snapshot(self):
        self.history.sync()
        report = self.history.report()
        self.assertEqual(report["errors"], [])
        return report["days"]

    def codex(self, total, last, ts=None):
        usage = {"total_token_usage": {"total_tokens": total}, "last_token_usage": {"total_tokens": last}}
        return json.dumps({"timestamp": ts or self.timestamp, "type": "event_msg",
                           "payload": {"type": "token_count", "info": usage}}) + "\n"

    def test_codex_resumes_partial_line_and_keeps_days_after_archive_and_restart(self):
        path = self.file("codex_home", "sessions/a.jsonl")
        first = self.codex(100, 100, "2026-03-29T21:59:00Z")
        second = self.codex(240, 140)
        path.write_text(first + second[:30])
        self.assertEqual(self.snapshot(), {"2026-03-29": {"codex": 100}})
        with path.open("a") as out:
            out.write(second[30:] + self.codex(240, 140, "2026-03-30T00:00:00Z"))
        expected = {"2026-03-29": {"codex": 100}, "2026-03-30": {"codex": 140}}
        self.assertEqual(self.snapshot(), expected)
        path.rename(self.file("codex_home", "archived_sessions/a.jsonl"))
        self.history = TokenActivity(self.config)
        self.assertEqual(self.snapshot(), expected)
        shutil.rmtree(self.config["codex_home"])
        self.assertEqual(self.snapshot(), expected)

    def test_account_backfill_keeps_local_days_and_survives_partial_responses_and_outages(self):
        day = "2026-02-12"
        self.account_days.return_value = {day: 12345, "2026-03-30": 120, "2026-04-04": 1}
        self.file("codex_home", "sessions/a.jsonl").write_text(self.codex(100, 100))
        self.assertEqual(self.snapshot(), {day: {"codex": 12345}, "2026-03-30": {"codex": 100},
                                          "2026-04-04": {"codex": 1}})
        self.account_days.return_value = {day: 12000}
        self.history = TokenActivity(self.config)
        self.assertEqual(self.snapshot()[day], {"codex": 12000})
        self.account_days.side_effect = TimeoutError()
        with self.assertLogs(level="WARNING"):
            self.history.sync()
        report = self.history.report()
        self.assertEqual(report["days"]["2026-04-04"], {"codex": 1})
        self.assertEqual(report["errors"], ["Codex account"])
        self.file("codex_home", "sessions/february.jsonl").write_text(self.codex(15, 15, day + "T12:15:00Z"))
        self.account_days.side_effect = None
        self.assertEqual(self.snapshot()[day], {"codex": 15})

    def test_imported_accounts_reconcile_overlapping_rollouts_and_survive_refresh(self):
        overlapping, imported_only, local_only = "2026-03-30", "2026-04-04", "2026-04-05"
        def export(*entries):
            return json.dumps({"dailyUsageBuckets": [{"startDate": d, "tokens": n} for d, n in entries]})
        self.account_days.return_value = {overlapping: 40, local_only: 20}
        self.file("codex_home", "sessions/a.jsonl").write_text(
            self.codex(100, 100) + self.codex(115, 15, local_only + "T12:00:00Z"))
        path = self.file("codex_usage_import_dir", "secondary.json")
        path.write_text(export((overlapping, 55), (imported_only, 12), (local_only, 0)))
        self.file("codex_usage_import_dir", "third.json").write_text(export((overlapping, 3)))
        self.assertEqual(self.snapshot(), {overlapping: {"codex": 98}, imported_only: {"codex": 12},
                                          local_only: {"codex": 15}})
        self.history = TokenActivity(self.config)
        with patch("sm_manager.token_activity.parse_codex_days", side_effect=AssertionError("re-read unchanged export")):
            self.assertEqual(self.snapshot()[overlapping]["codex"], 98)
        path.write_text(export((overlapping, 57)))
        self.account_days.return_value = {overlapping: 41}
        expected = {overlapping: {"codex": 101}, imported_only: {"codex": 12}, local_only: {"codex": 15}}
        self.assertEqual(self.snapshot(), expected)
        path.write_text(export((overlapping, 999), ("bad date", 25)))
        with self.assertLogs(level="WARNING"):
            self.history.sync()
        self.assertEqual(self.history.errors, ["Codex export"])
        self.assertEqual(self.history.report()["days"], expected)
        path.unlink()
        self.assertEqual(self.snapshot(), expected)

    @unittest.skipUnless(shutil.which("zstd"), "zstd unavailable")
    def test_compressed_rollout_and_replaced_source(self):
        path = self.file("codex_home", "sessions/a.jsonl")
        path.write_text(self.codex(20, 20))
        archive = self.file("codex_home", "archived_sessions/copy.jsonl.zst")
        archive.write_bytes(subprocess.check_output(["zstd", "-qc", str(path)]))
        self.assertEqual(self.snapshot()["2026-03-30"], {"codex": 20})
        path.write_text(self.codex(35, 35))
        self.assertEqual(self.snapshot()["2026-03-30"], {"codex": 55})

    def test_bad_archive_does_not_hide_healthy_history_and_is_retried(self):
        path = self.file("codex_home", "archived_sessions/a.jsonl.zst")
        path.write_bytes(b"broken")
        self.file("codex_home", "sessions/b.jsonl").write_text(self.codex(42, 42))
        with self.assertLogs(level="WARNING"):
            self.history.sync()
        report = self.history.report()
        self.assertEqual(report["days"]["2026-03-30"], {"codex": 42})
        self.assertEqual(report["errors"], ["codex"])
        path.unlink()
        self.assertEqual(self.snapshot()["2026-03-30"], {"codex": 42})

    def test_claude_response_blocks_and_subagent_copies(self):
        file = self.file("claude_home", "projects/p/chat.jsonl")
        def line(out):
            return json.dumps({"type": "assistant", "timestamp": self.timestamp,
                               "message": {"id": "m", "usage": {"input_tokens": 2, "cache_read_input_tokens": 100,
                                           "cache_creation_input_tokens": 30, "output_tokens": out}}}) + "\n"
        file.write_text(line(1) + line(5))
        self.file("claude_home", "projects/p/subagents/s.jsonl").write_text(line(5))
        self.assertEqual(self.snapshot(), {"2026-03-30": {"claude": 137}})

    def test_antigravity_counts_db_only_steps_and_checkpoints_once_with_wal_updates(self):
        def var(n):
            return bytes([(n & 127) | 128]) + var(n >> 7) if n >= 128 else bytes([n])

        def field(key, value):
            if isinstance(value, bytes):
                return var(key * 8 + 2) + var(len(value)) + value
            return var(key * 8) + var(value)

        ts = int(datetime.fromisoformat(self.timestamp).timestamp())
        meta = field(1, field(1, ts)) + field(9, field(2, 20) + field(3, 5) + field(5, 283))
        transcript = self.file("antigravity_home", "brain/convo/.system_generated/logs/transcript_full.jsonl")
        transcript.write_text(json.dumps({"step_index": 1, "created_at": self.timestamp, "type": "CHECKPOINT",
                                          "input_tokens": 20, "output_tokens": 5, "cache_read_tokens": 283}) + "\n")
        path = self.file("antigravity_home", "conversations/convo.db")
        with closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
            db.execute("INSERT INTO steps VALUES (1,?)", (meta,))
            db.commit()
            self.assertEqual(self.snapshot(), {"2026-03-30": {"antigravity": 308}})
            db.execute("INSERT INTO steps VALUES (2,?)", (meta,))
            db.commit()
            self.assertEqual(self.snapshot(), {"2026-03-30": {"antigravity": 616}})
