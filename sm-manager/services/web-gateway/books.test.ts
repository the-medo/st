import { expect, test } from "bun:test";
import { booksApi } from "./books";
import { createGateway } from "./gateway";
import type { Place } from "../../packages/books";

function fixture() {
  const calls: string[] = [];
  let position = { currentTime: 900, lastUpdate: 3, isFinished: false };
  const serve = booksApi("https://books.example/", (async (input, init) => {
    const path = new URL(String(input)).pathname;
    calls.push(path);
    const headers = new Headers(init?.headers);
    expect(headers.get("cookie")).toBeNull();
    if (path === "/audiobookshelf/auth/trusted-proxy") {
      expect(headers.get("origin")).toBe("https://books.example");
      return Response.json({ user: { accessToken: "private" } });
    }
    expect(headers.get("authorization")).toBe("Bearer private");
    if (path.endsWith("/items/demo/file/2")) {
      expect(headers.get("range")).toBe("bytes=8-9");
      return new Response("hi", {
        status: 206,
        headers: {
          "content-type": "audio/mp4",
          "set-cookie": "private",
          "content-range": "bytes 8-9/10",
          "accept-ranges": "bytes",
        },
      });
    }
    if (path.endsWith("/me/progress/demo")) {
      if (init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        position = {
          currentTime: payload.currentTime,
          lastUpdate: position.lastUpdate + 1,
          isFinished: payload.isFinished,
        };
      }
      return Response.json({ ...position, token: "secret" });
    }
    return new Response("", { status: 404 });
  }) as typeof fetch);
  const post = (expected: Place, seconds: number) =>
    serve(
      new Request("https://st.example/api/books/demo/progress", {
        method: "POST",
        headers: { "content-type": "application/json", "x-st-books": "1" },
        body: JSON.stringify({ seconds, duration: 1000, expected, finished: false }),
      }),
    );
  const get = (path: string, range?: string) =>
    serve(
      new Request("https://st.example/api/books/" + path, {
        headers: { cookie: "st=local", ...(range ? { range } : {}) },
      }),
    );
  return { get, post, calls };
}

test("a rewind is valid, an old phone cannot overwrite it, and two competing saves serialize", async () => {
  const { get, post } = fixture();
  const saved = (await (await get("demo/progress")).json()) as Place;
  expect(saved).toEqual({ seconds: 900, updated: 3, finished: false });
  const replies = await Promise.all([post(saved, 310), post(saved, 940)]);
  expect(replies.map((r) => r.status)).toEqual([200, 409]);
  expect(await replies[1]!.json()).toEqual({ seconds: 310, updated: 4, finished: false });
  expect((await post(saved, 970)).status).toBe(409);
  expect((await post(saved, -1)).status).toBe(400);
  expect((await post(saved, 1200)).status).toBe(400);
});
test("only fixed library operations and single audio ranges cross the gateway", async () => {
  const { get, calls } = fixture();
  for (const path of ["demo/audio/%2Fadmin", "demo/audio/xyz/extra", "demo/token", "demo/audio/..%2fother"])
    expect((await get(path)).status).toBe(404);
  expect((await get("demo/audio/2", "bytes=1-2,4-")).status).toBe(416);
  expect(calls).toHaveLength(0);
  const audio = await get("demo/audio/2", "bytes=8-9");
  expect(audio.status).toBe(206);
  expect(await audio.text()).toBe("hi");
  expect(audio.headers.get("content-range")).toBe("bytes 8-9/10");
  expect(audio.headers.has("set-cookie")).toBe(false);
  expect(calls).toHaveLength(2);
});
test("the single owner library does not inherit guest access or trust a local caller", async () => {
  const server = createGateway({
    port: 0,
    publicOrigin: "https://preview.example",
    ovisOrigin: "http://127.0.0.1:1",
    monitorOrigin: "http://127.0.0.1:2",
    ownerLogin: "owner",
    allowedLogins: ["guest"],
  });
  try {
    const status = async (login: string, host: string) =>
      (
        await fetch("http://127.0.0.1:" + server.port + "/api/books/library", {
          headers: { "tailscale-user-login": login, host },
        })
      ).status;
    expect(await status("guest", "preview.example")).toBe(403);
    expect(await status("owner", "127.0.0.1:" + server.port)).toBe(403);
    expect(await status("owner", "preview.example")).toBe(503);
  } finally {
    server.stop(true);
  }
});
