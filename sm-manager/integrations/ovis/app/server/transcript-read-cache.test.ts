import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationReadPending, readBound } from "./conversation-shared.ts";
import { readCachedHeader, readCachedRange } from "./transcript-read-cache.ts";
import { codexLastTurnEnd } from "./codex.ts";

const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function fixture(text: string) {
  const dir = fs.mkdtempSync(join(tmpdir(), "transcript-cache-"));
  directories.push(dir);
  const path = join(dir, "history.jsonl");
  fs.writeFileSync(path, text);
  return path;
}

test("unchanged history is read once and short metadata needs only one small read", () => {
  const path = fixture('{"type":"session_meta"}\n' + "x".repeat(1024 * 1024));
  const read = spyOn(fs, "readSync");
  try {
    expect(readCachedHeader(path)).toBe('{"type":"session_meta"}');
    expect(read.mock.calls[0]![1].byteLength).toBe(4096);
    expect(readCachedHeader(path)).toBe('{"type":"session_meta"}');
    expect(read).toHaveBeenCalledTimes(1);
    const tail = readCachedRange(path, 100, 100 + 1024 * 1024 - 100);
    for (let i = 0; i < 50; i++) expect(readCachedRange(path, 100, 1024 * 1024)).toBe(tail);
    expect(read).toHaveBeenCalledTimes(2);
  } finally { read.mockRestore(); }
});

test("appends, same-size rewrites, truncation and replacement cannot return old text", () => {
  const path = fixture("one\n");
  expect(readCachedRange(path, 0, 100)).toBe("one\n");
  fs.appendFileSync(path, "two\n");
  expect(readCachedRange(path, 0, 100)).toBe("one\ntwo\n");
  const old = fs.statSync(path);
  fs.writeFileSync(path, "new\nnew\n");
  fs.utimesSync(path, old.atime, old.mtime);
  expect(readCachedRange(path, 0, 100)).toBe("new\nnew\n");
  fs.truncateSync(path, 4);
  expect(readCachedRange(path, 0, 100)).toBe("new\n");
  const replacement = path + ".next";
  fs.writeFileSync(replacement, "end\n");
  fs.renameSync(replacement, path);
  expect(readCachedRange(path, 0, 100)).toBe("end\n");
  fs.unlinkSync(path);
  expect(() => readCachedRange(path, 0, 100)).toThrow();
});

test("a warm cache still enforces the authorized file identity", () => {
  const path = fixture("first\n");
  const authorized = fs.statSync(path, { bigint: true });
  expect(readCachedHeader(path)).toBe("first");
  fs.renameSync(path, path + ".old");
  fs.writeFileSync(path, "other\n");
  expect(readCachedHeader(path)).toBe("other");
  expect(() => readBound([[path, authorized]], () => readCachedHeader(path))).toThrow(ConversationReadPending);
  expect(() => readBound([[path, authorized]], () => readCachedRange(path, 0, 6))).toThrow(ConversationReadPending);
});

test("large UTF-8 headers span chunks and retain the original limit", () => {
  const header = JSON.stringify({ text: "ž".repeat(8000) });
  const path = fixture(header + "\nignored");
  expect(readCachedHeader(path)).toBe(header);
  fs.writeFileSync(path, "x".repeat(256 * 1024));
  expect(() => readCachedHeader(path)).toThrow("rollout header longer than the read");
});

test("cached completion status follows a new turn, abort, rewrite and replacement", async () => {
  const event = (type: string) => JSON.stringify({ type: "event_msg", payload: { type, turn_id: "turn" } }) + "\n";
  const path = fixture(event("task_complete"));
  expect(await codexLastTurnEnd(path)).toBe("answered");
  expect(await codexLastTurnEnd(path)).toBe("answered");
  fs.appendFileSync(path, event("task_started"));
  expect(await codexLastTurnEnd(path)).toBe("running");
  fs.appendFileSync(path, event("turn_aborted"));
  expect(await codexLastTurnEnd(path)).toBe("answered");
  fs.writeFileSync(path, event("task_started"));
  expect(await codexLastTurnEnd(path)).toBe("running");
  fs.renameSync(path, path + ".old");
  fs.writeFileSync(path, "");
  expect(await codexLastTurnEnd(path)).toBeNull();
});
