import { closeSync, fstatSync, readSync } from "node:fs";
import { ConversationReadPending, openBound } from "./conversation-shared.ts";

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 1024;
const MAX_RANGE = 1024 * 1024;
const entries = new Map<string, { version: string; text: string; weight: number }>();
let retained = 0;

const version = (stat: ReturnType<typeof identity>) =>
  `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const identity = (fd: number) => fstatSync(fd, { bigint: true });

/** Cache bytes, never a pane's ownership decision. Every hit still opens the
 * authorized path, checks readBound and permissions, and checks the file version.
 * Appends, rewrites, truncation and replacement therefore invalidate immediately. */
function readCached(path: string, key: string, read: (fd: number) => Buffer): string {
  const fd = openBound(path);
  try {
    const stat = identity(fd);
    if (!stat.isFile()) throw new ConversationReadPending();
    const current = version(stat);
    const previous = entries.get(key);
    if (previous !== undefined) {
      entries.delete(key);
      retained -= previous.weight;
      if (previous.version === current) {
        entries.set(key, previous);
        retained += previous.weight;
        return previous.text;
      }
    }
    const bytes = read(fd);
    const text = bytes.toString("utf8");
    if (bytes.length <= MAX_RANGE && version(identity(fd)) === current) {
      const weight = text.length * 2;
      entries.set(key, { version: current, text, weight });
      retained += weight;
      while (retained > MAX_BYTES || entries.size > MAX_ENTRIES) {
        const oldest = entries.keys().next().value!;
        retained -= entries.get(oldest)!.weight;
        entries.delete(oldest);
      }
    }
    return text;
  } finally { closeSync(fd); }
}

export function readCachedRange(path: string, start: number, end: number): string {
  return readCached(path, JSON.stringify([path, start, end]), (fd) => {
    const buffer = Buffer.alloc(Math.max(0, end - start));
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, start));
  });
}

/** Session metadata is one line, usually much smaller than the 256 KiB ceiling. */
export function readCachedHeader(path: string): string {
  return readCached(path, JSON.stringify([path, "header"]), (fd) => {
    const chunks: Buffer[] = [];
    const limit = 256 * 1024;
    let offset = 0;
    while (offset < limit) {
      const buffer = Buffer.alloc(Math.min(4096, limit - offset));
      const length = readSync(fd, buffer, 0, buffer.length, offset);
      const end = buffer.subarray(0, length).indexOf(0x0a);
      chunks.push(buffer.subarray(0, end === -1 ? length : end));
      if (end !== -1 || length < buffer.length) return Buffer.concat(chunks);
      offset += length;
    }
    throw new Error("rollout header longer than the read");
  });
}
