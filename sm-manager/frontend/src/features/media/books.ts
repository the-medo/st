import type { Book, Place, Title } from "../../../../packages/books";
import { samePlace } from "../../../../packages/books";
export type { Book, Title, Place };

export function clock(n: number) {
  const s = Math.floor(Math.max(0, n));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export function remaining(s: number) {
  const min = Math.max(0, Math.floor(s / 60));
  return (min >= 60 ? Math.floor(min / 60) + "h " : "") + (min % 60) + "m";
}
export const name = (book: Title) => book.title.replace(/\s*\(Unabridged\)$/i, "");
export const cover = (book: Title) => "/api/books/" + book.id + "/cover";
export function chapter(book: Book, s: number) {
  return book.chapters.filter((c) => c.start <= s).at(-1);
}
export function trackAt(book: Book, s: number) {
  return Math.max(0, book.tracks.filter((t) => t.start <= s).length - 1);
}
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch("/api/books/" + path, {
    cache: "no-store",
    method: body ? "POST" : "GET",
    keepalive: !!body,
    signal: AbortSignal.timeout(15000),
    headers: body ? { "Content-Type": "application/json", "X-ST-Books": "1" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(response.status === 409 ? "conflict" : "Unavailable");
  return response.json();
}

// One player per S.T. tab. A paused player has no authority to write until it
// has fetched the current place again. Persist failed saves across page reloads.
export class Reader {
  book?: Book;
  position = 0;
  rate = 1;
  sleep = 0;
  status = "";
  checking = false;
  conflict?: { local: number; remote: Place };
  failed = false;
  audio = new Audio();
  private track = 0;
  private generation = 0;
  private dirty = false;
  private saves = Promise.resolve();
  private lastSave = 0;
  private timer?: number;
  private key = (id: string) => "st-books.pending." + id;

  constructor(private redraw: () => void) {
    this.audio.preload = "none";
    this.audio.ontimeupdate = () => {
      if (!this.book || this.audio.paused || this.audio.seeking || this.audio.readyState < 2) return;
      this.position = Math.min(
        this.book.duration,
        this.book.tracks[this.track]!.start + this.audio.currentTime,
      );
      this.dirty = true;
      if (Date.now() - this.lastSave > 12000) this.flush();
      this.redraw();
    };
    this.audio.onpause = () => {
      if (this.audio.paused && !this.audio.ended && !this.checking) this.flush();
      this.redraw();
    };
    this.audio.onended = () => {
      if (!this.book) return;
      const next = this.book.tracks[this.track + 1];
      if (next) this.load(next.start, true);
      else {
        this.position = this.book.duration;
        this.dirty = true;
        this.flush(true);
      }
    };
    this.audio.onerror = () => {
      if (!this.audio.getAttribute("src")) return;
      this.status = "Audio unavailable. Check your connection and retry.";
      this.failed = true;
      this.redraw();
    };
  }
  mount() {
    const flush = () => this.flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      this.close();
    };
  }
  get playing() {
    return !this.audio.paused;
  }
  private remember(book: Book, seconds: number, finished: boolean) {
    try {
      localStorage.setItem(this.key(book.id), JSON.stringify({ expected: book.place, seconds, finished }));
    } catch {}
  }
  private flush(finished = false) {
    const book = this.book,
      seconds = this.position;
    if (!book || !this.dirty || this.conflict) return;
    this.lastSave = Date.now();
    this.dirty = false;
    this.remember(book, seconds, finished);
    this.saves = this.saves.then(async () => {
      if (this.conflict && book === this.book) return;
      try {
        book.place = await api<Place>(book.id + "/progress", {
          expected: book.place,
          seconds,
          finished,
          duration: book.duration,
        });
        if (book === this.book) {
          this.status = "Synced just now";
          this.failed = false;
        }
        const key = this.key(book.id);
        const pending = JSON.parse(localStorage.getItem(key) || "null");
        if (pending?.seconds === seconds) localStorage.removeItem(key);
        else if (pending) this.remember(book, pending.seconds, pending.finished);
      } catch (e) {
        if (book !== this.book) return;
        this.failed = true;
        this.status = "Saved on this device · Sync pending";
        if (e instanceof Error && e.message === "conflict") {
          this.dirty = false;
          this.audio.pause();
          this.status = "Position changed on another device. Press play to compare.";
        }
      } finally {
        this.redraw();
      }
    });
  }
  pause() {
    if (this.playing && this.book && this.audio.readyState >= 2 && !this.audio.seeking) {
      this.position = Math.min(
        this.book.duration,
        this.book.tracks[this.track]!.start + this.audio.currentTime,
      );
      this.dirty = true;
    }
    this.audio.pause();
    this.flush();
    this.redraw();
  }
  toggle() {
    if (this.playing) this.pause();
    else if (this.book) void this.open(this.book.id);
  }
  async open(id: string, explicit?: number) {
    if (this.checking) return;
    this.pause();
    const generation = ++this.generation;
    this.checking = true;
    this.failed = false;
    this.conflict = undefined;
    this.status = "Checking your place…";
    this.redraw();
    try {
      await this.saves;
      const book = await api<Book>(id);
      if (this.generation !== generation) return;
      this.book = book;
      const saved = book.place;
      let seconds = saved.finished ? 0 : saved.seconds;
      const pending = JSON.parse(localStorage.getItem(this.key(id)) || "null");
      if (pending && explicit === undefined && pending.seconds !== seconds) {
        if (!samePlace(pending.expected, saved)) {
          this.conflict = { local: pending.seconds, remote: saved };
          this.position = seconds;
          this.status = "Two saved positions";
          return;
        }
        seconds = pending.seconds;
      }
      this.status = pending ? "Sync pending" : "Synced just now";
      this.load(explicit ?? seconds, true);
      if (explicit !== undefined || pending) {
        this.dirty = true;
        this.flush();
      }
    } catch {
      this.failed = true;
      this.status = "Couldn’t check your place. Check your connection and try again.";
    } finally {
      this.checking = false;
      this.redraw();
    }
  }
  private load(seconds: number, play: boolean) {
    const book = this.book!;
    this.position = Math.max(0, Math.min(seconds, book.duration));
    this.track = trackAt(book, this.position);
    const t = book.tracks[this.track]!;
    const src = "/api/books/" + book.id + "/audio/" + t.file;
    const offset = this.position - t.start;
    const changed = this.audio.getAttribute("src") !== src || this.audio.error;
    if (changed) this.audio.src = src;
    this.audio.currentTime = offset;
    this.audio.onloadedmetadata = () => {
      if (Math.abs(this.audio.currentTime - offset) > 1) this.audio.currentTime = offset;
    };
    this.audio.onplaying = () => {
      // A server or format that cannot seek must never reset the saved position.
      if (this.audio.currentTime + 2 < offset) {
        this.dirty = false;
        this.audio.pause();
        this.status = "Couldn’t seek to your place. Try again.";
        this.failed = true;
      }
      this.audio.onplaying = null;
      this.redraw();
    };
    this.audio.playbackRate = this.rate;
    this.lastSave = Date.now();
    if (play)
      this.audio.play().catch((e) => {
        if (e.name !== "AbortError") {
          this.status = "Unable to play this track. Try again.";
          this.failed = true;
          this.redraw();
        }
      });
    this.redraw();
  }
  seek(seconds: number) {
    if (!this.book || this.checking || this.conflict) return;
    this.load(seconds, this.playing);
    this.dirty = true;
    this.flush();
  }
  speed(rate: number) {
    this.audio.playbackRate = this.rate = rate;
    this.redraw();
  }
  timerMinutes(minutes: number) {
    window.clearTimeout(this.timer);
    this.sleep = minutes;
    if (minutes)
      this.timer = window.setTimeout(() => {
        this.sleep = 0;
        this.pause();
      }, minutes * 60000);
    this.redraw();
  }
  async mark() {
    const book = this.book;
    if (!book) return;
    const time = Math.floor(this.position);
    const title = chapter(book, time)?.title || name(book);
    try {
      await api(book.id + "/bookmark", { time, title });
      book.bookmarks = [...book.bookmarks.filter((b) => b.time !== time), { time, title }];
      this.status = "Bookmark saved";
    } catch {
      this.status = "Bookmark could not be saved.";
    }
    this.redraw();
  }
  close() {
    ++this.generation;
    this.pause();
    this.timerMinutes(0);
    this.book = undefined;
    this.audio.removeAttribute("src");
    this.audio.load();
    this.conflict = undefined;
    this.status = "";
    this.failed = false;
    this.redraw();
  }
}
