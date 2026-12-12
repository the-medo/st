import { smallJson } from "./widgets";
import { samePlace, type Place, type Title, type Book } from "../../packages/books";

type Progress = { libraryItemId: string; currentTime: number; lastUpdate: number; isFinished: boolean };
type Item = {
  id: string;
  mediaType: string;
  isMissing: boolean;
  addedAt: number;
  media: {
    duration: number;
    numAudioFiles: number;
    numTracks: number;
    metadata: { title: string; authorName?: string; narratorName?: string; seriesName?: string };
    chapters?: Book["chapters"];
    tracks?: { contentUrl: string; startOffset: number; duration: number }[];
  };
};
const place = (p?: Progress): Place => ({
  seconds: p?.currentTime ?? 0,
  updated: p?.lastUpdate ?? 0,
  finished: !!p?.isFinished,
});
function describe(item: Item, saved: Place): Title {
  const m = item.media.metadata;
  return {
    id: item.id,
    title: m.title,
    author: m.authorName ?? "",
    narrator: m.narratorName ?? "",
    series: m.seriesName ?? "",
    duration: item.media.duration,
    added: item.addedAt,
    place: saved,
  };
}
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });
const fail = (status: number) => json({ error: "Audiobookshelf unavailable" }, status);
const idPattern = /^[a-zA-Z0-9_-]{1,100}$/;
class Status extends Error {
  constructor(readonly status: number) {
    super("Audiobookshelf request failed");
  }
}

// This is a fixed set of operations on the configured library, never a general proxy.
// Keep sign-in material, user profiles and filesystem metadata on the gateway.
export function booksApi(configured?: string, send: typeof fetch = fetch) {
  const url = configured && new URL(configured);
  if (!url || url.protocol !== "https:" || url.username || url.password)
    return async (_request: Request) => fail(503);
  const origin = url.origin;
  const base = origin + (url.pathname === "/" ? "/audiobookshelf" : url.pathname.replace(/\/+$/, ""));
  let login: Promise<string> | undefined;
  async function signIn() {
    const response = await send(base + "/auth/trusted-proxy", {
      method: "POST",
      redirect: "error",
      headers: { origin },
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Status(503);
    }
    const { user } = (await response.json()) as { user?: { accessToken?: string } };
    if (!user?.accessToken) throw new Status(503);
    return user.accessToken;
  }
  async function api(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const auth = (login ??= signIn());
    let token: string;
    try {
      token = await auth;
    } catch (error) {
      if (login === auth) login = undefined;
      throw error;
    }
    const headers = new Headers(init.headers);
    headers.set("authorization", "Bearer " + token);
    if (init.body) headers.set("content-type", "application/json");
    const response = await send(base + "/api/" + path, {
      signal: AbortSignal.timeout(9000),
      ...init,
      headers,
      redirect: "error",
    });
    if (response.ok) return response;
    await response.body?.cancel();
    if (response.status === 401 && retry) {
      if (login === auth) login = undefined;
      return api(path, init, false);
    }
    throw new Status(response.status);
  }
  async function get<T>(path: string): Promise<T> {
    return (await (await api(path)).json()) as T;
  }
  async function read(id: string) {
    try {
      return place(await get<Progress>("me/progress/" + id));
    } catch (e) {
      if (e instanceof Status && e.status === 404) return place();
      throw e;
    }
  }
  async function catalog() {
    const [{ libraries }, { mediaProgress }] = await Promise.all([
      get<{ libraries: { id: string; mediaType: string }[] }>("libraries"),
      get<{ mediaProgress: Progress[] }>("me/progress"),
    ]);
    const places = new Map(mediaProgress.map((p) => [p.libraryItemId, place(p)]));
    const books: Title[] = [];
    for (const lib of libraries) {
      if (lib.mediaType !== "book" || !idPattern.test(lib.id)) continue;
      for (let page = 0; ; page++) {
        const { results, total } = await get<{ results: Item[]; total: number }>(
          "libraries/" + lib.id + "/items?minified=1&limit=200&page=" + page,
        );
        for (const item of results) {
          if (
            item.mediaType !== "book" ||
            item.isMissing ||
            !idPattern.test(item.id) ||
            !(item.media.numAudioFiles || item.media.numTracks) ||
            !item.media.duration
          )
            continue;
          books.push(describe(item, places.get(item.id) ?? place()));
        }
        if (!results.length || (page + 1) * 200 >= total) break;
      }
    }
    return { books: books.sort((a, b) => b.place.updated - a.place.updated || b.added - a.added) };
  }
  async function detail(id: string): Promise<Book> {
    const [item, saved, { bookmarks }] = await Promise.all([
      get<Item>("items/" + id + "?expanded=1"),
      read(id),
      get<{ bookmarks: Book["bookmarks"] }>("me/bookmarks/" + id),
    ]);
    const tracks = (item.media.tracks ?? []).map((t) => {
      const file = t.contentUrl.split("/").pop() ?? "";
      if (!idPattern.test(file)) throw new Status(422);
      return { file, start: t.startOffset, duration: t.duration };
    });
    if (!tracks.length) throw new Status(422);
    return {
      ...describe(item, saved),
      tracks,
      chapters: (item.media.chapters ?? []).map(({ title, start, end }) => ({ title, start, end })),
      bookmarks: bookmarks.map(({ time, title }) => ({ time, title })),
    };
  }
  // Serialize the read/compare/write on this gateway. Never guess based on which
  // position is farther along. Rewinds are intentional too.
  const pending = new Map<string, Promise<Response>>();
  async function save(id: string, data: Record<string, unknown>) {
    const { seconds, duration, expected, finished } = data;
    if (
      typeof seconds !== "number" ||
      typeof duration !== "number" ||
      !Number.isFinite(duration) ||
      !(duration > 0 && seconds >= 0 && seconds <= duration) ||
      typeof finished !== "boolean" ||
      !expected ||
      typeof expected !== "object"
    )
      return fail(400);
    const current = await read(id);
    if (!samePlace(current, expected as Place)) return json(current, 409);
    if (current.seconds === seconds && current.finished === finished) return json(current);
    const response = await api("me/progress/" + id, {
      method: "PATCH",
      body: JSON.stringify({
        currentTime: seconds,
        duration,
        progress: seconds / duration,
        isFinished: finished,
      }),
    });
    await response.body?.cancel();
    return json(await read(id));
  }
  return async (request: Request) => {
    const path = new URL(request.url).pathname.slice("/api/books/".length);
    try {
      if (path === "library" && request.method === "GET") return json(await catalog());
      if (path === "bookmarks" && request.method === "GET") {
        const { bookmarks } = await get<{ bookmarks: { libraryItemId: string }[] }>("me/bookmarks");
        const ids = [...new Set(bookmarks.map((b) => b.libraryItemId).filter((id) => idPattern.test(id)))];
        const books: Book[] = [];
        for (const id of ids) {
          try {
            books.push(await detail(id));
          } catch (e) {
            if (!(e instanceof Status && [404, 422].includes(e.status))) throw e;
          }
        }
        return json({ books });
      }
      const [id, action, file, ...extra] = path.split("/");
      if (!id || !idPattern.test(id) || extra.length || (file !== undefined && action !== "audio"))
        return fail(404);
      if (request.method === "GET") {
        if (!action) return json(await detail(id));
        if (action === "progress") return json(await read(id));
        const cover = action === "cover";
        if (!cover && !(action === "audio" && file && idPattern.test(file))) return fail(404);
        const range = request.headers.get("range");
        if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return fail(416);
        const upstream = await api(
          "items/" + id + (cover ? "/cover?width=640&format=jpeg" : "/file/" + file),
          { headers: range ? { range } : {}, signal: request.signal },
        );
        const type = upstream.headers.get("content-type") ?? "";
        if (
          !(
            cover ? /^image\/(jpeg|png|webp|avif)\b/i : /^(audio\/|video\/mp4|application\/octet-stream)/i
          ).test(type)
        ) {
          await upstream.body?.cancel();
          return fail(415);
        }
        const headers = new Headers({
          "cache-control": cover ? "private, max-age=3600" : "private, no-store",
          "x-content-type-options": "nosniff",
          "content-type": type,
        });
        for (const key of ["content-length", "content-range", "accept-ranges"]) {
          const value = upstream.headers.get(key);
          if (value) headers.set(key, value);
        }
        return new Response(upstream.body, { headers, status: upstream.status });
      }
      if (request.method !== "POST" || request.headers.get("x-st-books") !== "1") return fail(403);
      const data = await smallJson(request, 2048);
      if (!data) return fail(400);
      if (action === "bookmark") {
        const { time, title } = data;
        if (
          typeof time !== "number" ||
          !Number.isSafeInteger(time) ||
          time < 0 ||
          typeof title !== "string" ||
          !title.trim() ||
          title.length > 200
        )
          return fail(400);
        const result = await api("me/item/" + id + "/bookmark", {
          method: "POST",
          body: JSON.stringify({ time, title }),
        });
        await result.body?.cancel();
        return json({ time, title });
      }
      if (action !== "progress") return fail(404);
      const prior = pending.get(id);
      const task = (async () => {
        await prior?.catch(() => {});
        return save(id, data);
      })();
      pending.set(id, task);
      try {
        return await task;
      } finally {
        if (pending.get(id) === task) pending.delete(id);
      }
    } catch (e) {
      return fail(e instanceof Status ? e.status : 503);
    }
  };
}
