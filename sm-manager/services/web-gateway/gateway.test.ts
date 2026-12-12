import { expect, test } from "bun:test";
import { createGateway } from "./gateway";
test("cross-site links open app pages without allowing cross-site APIs or embedded requests", async () => {
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("shell"),
  });
  const gateway = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
  });
  const navigation = {
    "sec-fetch-site": "cross-site",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  };
  const request = (
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
  ) =>
    fetch(`http://127.0.0.1:${gateway.port}${path}`, {
      method,
      headers: { ...navigation, ...headers },
    });
  try {
    for (const path of [
      "/",
      "/overview?workmode=1",
      "/projects",
      "/github",
      "/agents",
      "/agents/chat/example",
      "/agents/token-activity",
      "/agents/session/example",
      "/assistant",
      "/artifacts",
      "/audiobookshelf",
      "/notes",
      "/notes/42",
      "/devices",
      "/devices/7",
      "/planner/tasks",
      "/planner/calendar",
    ])
      expect((await request(path)).status).toBe(200);
    for (const path of [
      "/api/snapshot",
      "/api/agent-token-activity",
      "/api/night-mode",
      "/agents/api/medo/catalog",
      "/agents/ws",
      "/notes/api/sidebar",
      "/devices/api",
      "/audiobookshelf/api",
      "/planner/notes",
      "/planner/api/tasks",
      "/planner/calendar?st-embedded=1",
      "/assets/example.js",
    ])
      expect((await request(path)).status).toBe(403);
    const rejectedHeaders: Record<string, string>[] = [
      { "sec-fetch-mode": "cors" },
      { "sec-fetch-mode": "no-cors" },
      { "sec-fetch-dest": "iframe" },
      { "sec-fetch-dest": "empty" },
      { origin: "https://elsewhere.example" },
      { host: "elsewhere.example" },
    ];
    for (const headers of rejectedHeaders)
      expect((await request("/", headers)).status).toBe(403);
    expect((await request("/", {}, "POST")).status).toBe(403);
  } finally {
    gateway.stop(true);
    backend.stop(true);
  }
});
test("routes monitor and Ovis namespaces without dropping origin or authorization", async () => {
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (r) =>
      Response.json({
        path: new URL(r.url).pathname,
        origin: r.headers.get("origin"),
        cookie: r.headers.get("cookie"),
      }),
  });
  const g = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
    ownerLogin: "owner@example.test",
  });
  try {
    const base = `http://127.0.0.1:${g.port}`;
    expect(await (await fetch(base + "/api/snapshot")).json()).toMatchObject({
      path: "/api/snapshot",
    });
    for (const path of [
      "/ovis",
      "/ovis?pane=fixture",
      "/ovis/chat/fixture",
      "/ovis/api/medo/catalog",
      "/ovis/ws",
      "/ovis/assets/fixture.js",
    ]) {
      const response = await fetch(base + path, { redirect: "manual" });
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBe(null);
    }
    const r = await fetch(base + "/agents/api/medo/catalog", {
      headers: { Origin: base, Cookie: "st_v2_device=fixture" },
    });
    expect(await r.json()).toEqual({
      path: "/api/medo/catalog",
      origin: base,
      cookie: "st_v2_device=fixture",
    });
    expect(
      (await fetch(base + "/agents/api/updates/install", { method: "POST" }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(base + "/api/snapshot", {
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(base + "/api/snapshot", {
          headers: { Host: "evil.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(base + "/agents/api/medo/catalog", {
          headers: {
            Host: "st.example.test",
            "tailscale-user-login": "different@example.test",
          },
        })
      ).status,
    ).toBe(403);
  } finally {
    g.stop(true);
    backend.stop(true);
  }
});
test("WebSocket waits for upstream authorization and carries text and binary without replay", async () => {
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(r, s) {
      if (r.headers.get("cookie") !== "fixture=authorized")
        return new Response("Denied", { status: 401 });
      if (s.upgrade(r)) return;
      return new Response("", { status: 400 });
    },
    websocket: {
      message(ws, m) {
        ws.send(m);
      },
    },
  });
  const g = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
  });
  try {
    const denied = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${g.port}/agents/ws`);
      ws.onopen = () => {
        ws.close();
        resolve(false);
      };
      ws.onerror = () => resolve(true);
    });
    expect(denied).toBe(true);
    const received = await new Promise<(string | number[])[]>(
      (resolve, reject) => {
        const result: (string | number[])[] = [];
        const ws = new WebSocket(`ws://127.0.0.1:${g.port}/agents/ws`, {
          headers: { Cookie: "fixture=authorized" },
        });
        ws.binaryType = "arraybuffer";
        ws.onerror = () => reject(new Error("Socket failed"));
        ws.onopen = () => {
          ws.send("hello");
          ws.send(new Uint8Array([1, 2, 3]));
        };
        ws.onmessage = (e) => {
          result.push(
            typeof e.data === "string"
              ? e.data
              : Array.from(new Uint8Array(e.data)),
          );
          if (result.length === 2) {
            ws.close();
            resolve(result);
          }
        };
      },
    );
    expect(received).toEqual(["hello", [1, 2, 3]]);
  } finally {
    g.stop(true);
    backend.stop(true);
  }
});
test("compressed assets and streaming bodies survive forwarding", async () => {
  const encoded = Bun.gzipSync("console asset");
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(r) {
      return new URL(r.url).pathname === "/gzip"
        ? new Response(encoded, {
            headers: {
              "content-encoding": "gzip",
              "content-length": String(encoded.length),
              "content-type": "text/plain",
            },
          })
        : new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode("data: first\n\n"));
                c.enqueue(new TextEncoder().encode("data: last\n\n"));
                c.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
    },
  });
  const g = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
  });
  try {
    expect(await (await fetch(`http://127.0.0.1:${g.port}/gzip`)).text()).toBe(
      "console asset",
    );
    expect(
      await (await fetch(`http://127.0.0.1:${g.port}/agents/api/events`)).text(),
    ).toBe("data: first\n\ndata: last\n\n");
  } finally {
    g.stop(true);
    backend.stop(true);
  }
});

test("local ingress drops proxy assertions while public ingress preserves Tailscale identity", async () => {
  const backend = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (r) =>
      Response.json(
        Object.fromEntries(
          [
            "host",
            "origin",
            "x-forwarded-host",
            "x-forwarded-for",
            "tailscale-user-login",
          ].map((k) => [k, r.headers.get(k)]),
        ),
      ),
  });
  const gateway = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${backend.port}`,
    ovisOrigin: `http://127.0.0.1:${backend.port}`,
    ownerLogin: "owner@example.test",
  });
  try {
    const local = `http://127.0.0.1:${gateway.port}`;
    const response = await fetch(local + "/agents/api/health", {
      headers: {
        "x-forwarded-host": "forged.invalid",
        "x-forwarded-for": "100.64.0.1",
        "tailscale-user-login": "owner@example.test",
      },
    });
    expect(await response.json()).toMatchObject({
      host: `127.0.0.1:${gateway.port}`,
      "x-forwarded-host": null,
      "x-forwarded-for": null,
      "tailscale-user-login": null,
    });
    const remote = await fetch(local + "/agents/api/health", {
      headers: {
        host: "st.example.test",
        origin: "https://st.example.test",
        "x-forwarded-host": "forged.invalid",
        "x-forwarded-for": "100.64.0.1",
        "tailscale-user-login": "owner@example.test",
      },
    });
    expect(await remote.json()).toMatchObject({
      host: "st.example.test",
      origin: "https://st.example.test",
      "x-forwarded-host": "st.example.test",
      "x-forwarded-for": "100.64.0.1",
      "tailscale-user-login": "owner@example.test",
    });
    for (const path of ["/api/runtime", "/api/access/tailscale/serve"])
      expect(
        (await fetch(local + "/agents" + path, { method: "POST" })).status,
      ).toBe(403);
  } finally {
    gateway.stop(true);
    backend.stop(true);
  }
});

test("proxies /notes/api/* to stappd with owner check and injected bearer token", async () => {
  const stapp = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (r) =>
      Response.json({
        path: new URL(r.url).pathname,
        auth: r.headers.get("authorization"),
        host: r.headers.get("host"),
        origin: r.headers.get("origin"),
      }),
  });
  const monitor = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("monitor"),
  });
  const gateway = createGateway({
    port: 0,
    publicOrigin: "https://st.example.test",
    monitorOrigin: `http://127.0.0.1:${monitor.port}`,
    ovisOrigin: `http://127.0.0.1:${monitor.port}`,
    stappOrigin: `http://127.0.0.1:${stapp.port}`,
    stappToken: "secret-panel-key",
    ownerLogin: "owner@example.test",
  });
  try {
    const base = `http://127.0.0.1:${gateway.port}`;
    const ok = await fetch(`${base}/notes/api/sidebar`, {
      headers: {
        host: "st.example.test",
        origin: "https://st.example.test",
        "tailscale-user-login": "owner@example.test",
      },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      path: "/api/notes/sidebar",
      auth: "Bearer secret-panel-key",
      host: `127.0.0.1:${stapp.port}`,
      origin: null,
    });
    const denied = await fetch(`${base}/notes/api/sidebar`, {
      headers: {
        host: "st.example.test",
        origin: "https://st.example.test",
        "tailscale-user-login": "other@example.test",
      },
    });
    expect(denied.status).toBe(403);
    const devices = await fetch(`${base}/devices/api/7/documents/42?version=3`, {
      headers: {
        host: "st.example.test",
        origin: "https://st.example.test",
        "tailscale-user-login": "owner@example.test",
      },
    });
    expect(await devices.json()).toEqual({
      path: "/api/devices/7/documents/42",
      auth: "Bearer secret-panel-key",
      host: `127.0.0.1:${stapp.port}`,
      origin: null,
    });
    const list = await fetch(`${base}/devices/api`, {
      headers: { host: "st.example.test", "tailscale-user-login": "owner@example.test" },
    });
    expect(((await list.json()) as { path: string }).path).toBe("/api/devices");
    const deniedDevices = await fetch(`${base}/devices/api`, {
      headers: { host: "st.example.test", "tailscale-user-login": "other@example.test" },
    });
    expect(deniedDevices.status).toBe(403);
    expect(await deniedDevices.text()).toBe("Devices owner access required");
  } finally {
    gateway.stop(true);
    stapp.stop(true);
    monitor.stop(true);
  }
});

test("widget reads and completions use the private identity and a fixed upstream operation", async () => {
  const calls: {path: string; auth: string | null; body: string}[] = [];
  const backend = Bun.serve({hostname: "127.0.0.1", port: 0, async fetch(request) {
    calls.push({path: new URL(request.url).pathname, auth: request.headers.get("authorization"), body: await request.text()});
    if (request.method === "POST") {
      const {action, args} = JSON.parse(calls.at(-1)!.body);
      if (action === "save" && args.id === "one") {
        if (args.version !== "v1") return Response.json({}, {status:409});
        return Response.json({kind:"task", id:"one", title:"Renamed", version:"v2", recurrence_rule:"FREQ=MONTHLY"});
      }
    }
    return Response.json({records: [{kind: "task", id: "one", title: "Test", version: "v1", priority: 5, recurrence_rule: "FREQ=MONTHLY", body: "private details"},
      {kind: "event", title: "Lunch", web_calendar: "work", calendar_color: "#8844aaFF", body: "private notes"}]});
  }});
  const base = `http://127.0.0.1:${backend.port}`;
  const gateway = createGateway({port: 0, publicOrigin: "https://console.example", monitorOrigin: base, ovisOrigin: base,
    stappOrigin: base, stappToken: "fixture-token", ownerLogin: "owner", ownerAuth: {origin: "https://identity.example", sessionSecret: "x".repeat(32)}});
  const call = (path: string, extra: Record<string,string> = {}, payload?: object) => fetch(
    `http://127.0.0.1:${gateway.port}/api/widgets/${path}`, {method: payload ? "POST" : "GET",
      headers: {host: "identity.example", "tailscale-user-login": "owner", "x-st-widget": "1", "content-type": "application/json", ...extra},
      body: payload ? JSON.stringify(payload) : undefined});
  try {
    expect((await call("planner", {"tailscale-user-login": "visitor"})).status).toBe(403);
    expect((await call("planner", {"x-st-widget": ""})).status).toBe(403);
    expect((await call("complete", {"sec-fetch-site":"cross-site"}, {})).status).toBe(403);
    expect(calls).toHaveLength(0);
    expect(await (await call("connection")).json()).toEqual({api:"https://identity.example", web:"https://console.example"});
    expect(await (await call("planner")).json()).toEqual({projects:[], records:[{kind:"task", id:"one", title:"Test", version:"v1", priority:5, recurring:true},
      {kind:"event", title:"Lunch", web_calendar:"work", calendar_color:"#8844aaFF"}]});
    const key = "0e94149e-3c11-4cf9-aceb-34ad93157031";
    expect((await call("complete", {}, {id:"one", version:"v1", key, action:"delete"})).status).toBe(200);
    expect(JSON.parse(calls[1]!.body)).toEqual({action:"complete",args:{id:"one",version:"v1"},idempotency_key:key});
    expect(calls[1]!.auth).toBe("Bearer fixture-token");
    const draft = {title:"every 1st Faktura", zone:"Europe/Paris"};
    expect((await call("task-date", {}, draft)).status).toBe(200);
    expect(JSON.parse(calls[2]!.body)).toEqual({action:"parse_task", args:draft});
    expect((await call("tasks", {}, draft)).status).toBe(400);
    expect((await call("tasks", {"sec-fetch-site":"cross-site"}, {...draft, key})).status).toBe(403);
    const task = {title:"Faktura",priority:1,location:"Office",project_id:"work",zone:"Europe/Paris",due:"2026-12-01",recurrence:{frequency:"monthly",monthdays:[1]}};
    expect((await call("tasks", {}, {...task, key, kind:"event", id:"another-record"})).status).toBe(200);
    expect(JSON.parse(calls[3]!.body)).toEqual({action:"save",args:{kind:"task",...task,body:"",parse_dates:false},idempotency_key:key});
    const webPreview = (login: string) => fetch(`http://127.0.0.1:${gateway.port}/api/task-date`, {
      method:"POST", headers:{host:"identity.example",origin:"https://identity.example","tailscale-user-login":login,
        "content-type":"application/json"}, body:JSON.stringify(draft)
    });
    expect((await webPreview("visitor")).status).toBe(403);
    expect((await webPreview("owner")).status).toBe(200);
    expect(JSON.parse(calls[4]!.body)).toEqual({action:"parse_task", args:draft});
    const detail = "task?id=one";
    expect((await call(detail, {"tailscale-user-login":"visitor"})).status).toBe(403);
    expect((await call("task?id=")).status).toBe(400);
    expect((await call("task?id=missing")).status).toBe(404);
    expect(await (await call(detail)).json()).toEqual({task:{id:"one", title:"Test", version:"v1", priority:5,
      body:"private details", recurrence_rule:"FREQ=MONTHLY"}, projects:[]});
    for (const changes of [{}, {done:true}, {id:"another"}, {kind:"event"}, {parse_dates:true}]) {
      expect((await call(detail, {}, {key, version:"v1", changes})).status).toBe(400);
    }
    const patch = {key, version:"v1", changes:{title:"Renamed", deadline:null}};
    expect((await call(detail, {}, {...patch, version:""})).status).toBe(400);
    expect((await call(detail, {}, {...patch, version:"stale"})).status).toBe(409);
    expect(await (await call(detail, {}, patch)).json()).toEqual({task:{id:"one", title:"Renamed", version:"v2", recurrence_rule:"FREQ=MONTHLY"}});
    expect(JSON.parse(calls.at(-1)!.body)).toEqual({action:"save", args:{kind:"task", id:"one", version:"v1",
      title:"Renamed", deadline:null, parse_dates:false}, idempotency_key:key});
  } finally { gateway.stop(true); backend.stop(true); }
});

test("gallery widget reads use the paired owner and only the dedicated gallery routes", async () => {
  const id = "550e8400-e29b-41d4-a716-446655440000";
  const requests: string[] = [];
  const page = {items: [{id, name: "test.jpg", data: "thumb"}], nextCursor: null};
  const backend = Bun.serve({hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url);
    requests.push(url.pathname + url.search);
    if (request.headers.get("authorization") !== "Bearer fixture") return new Response(null, {status: 401});
    if (url.pathname.endsWith("/photos")) return Response.json(page);
    if (url.pathname.endsWith("/next")) return Response.json(null);
    if (url.searchParams.get("cached") === "1") return Response.json({id});
    return new Response("private upstream error", {status: 502});
  }});
  const base = `http://127.0.0.1:${backend.port}`;
  const gateway = createGateway({publicOrigin: "https://console.example", port: 0, monitorOrigin: base, ovisOrigin: base,
    stappOrigin: base, stappToken: "fixture", ownerLogin: "owner", ownerAuth: {origin: "https://identity.example", sessionSecret: "x".repeat(32)}});
  const call = (path: string, extra: Record<string,string> = {}, method = "GET") => fetch(
    `http://127.0.0.1:${gateway.port}/api/widgets/gallery/${path}`, {method,
      headers: {host: "identity.example", "tailscale-user-login": "owner", "x-st-widget": "1", ...extra}});
  try {
    expect((await call("photos", {"tailscale-user-login": "guest"})).status).toBe(403);
    expect((await call("photos", {"x-st-widget": ""})).status).toBe(403);
    expect((await call("photo?id=invalid")).status).toBe(400);
    expect((await call("next?previous=invalid")).status).toBe(400);
    expect((await call("photos?cursor=")).status).toBe(400);
    expect((await call("photos", {}, "POST")).status).toBe(405);
    expect(requests).toEqual([]);
    const photos = await call("photos?cursor=a%2Bb&album=other");
    expect(photos.headers.get("cache-control")).toBe("no-store");
    expect(await photos.json()).toEqual(page);
    expect(await (await call("next?previous=" + id)).json()).toEqual({photo: null});
    expect(await (await call("photo?id=" + id + "&cached=1")).json()).toEqual({photo: {id}});
    const error = await call("photo?id=" + id);
    expect(error.status).toBe(502);
    expect(await error.json()).toEqual({error: "Gallery unavailable"});
    expect(requests).toEqual(["/api/asset/gallery/photos?cursor=a%2Bb", "/api/asset/gallery/next?previous=" + id,
      "/api/asset/gallery/photo/" + id + "?cached=1", "/api/asset/gallery/photo/" + id]);
  } finally { gateway.stop(true); backend.stop(true); }
});

test("Wren and shopping endpoints require the owner and reach the monitor with a private host", async () => {
  const backend = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch: (r) => Response.json({ host: r.headers.get("host"), path: new URL(r.url).pathname }),
  });
  const base = `http://127.0.0.1:${backend.port}`;
  try {
    for (const ownerLogin of [undefined, "owner@example.test"]) {
      const gateway = createGateway({ port: 0, monitorOrigin: base, ovisOrigin: base,
        publicOrigin: "https://st.example.test", ownerLogin });
      try {
        for (const [path, method] of [
          ["/api/wren", "GET"], ["/api/wren/offset", "POST"],
          ["/api/shopping", "GET"], ["/api/shopping/categories", "GET"], ["/api/shopping/purchases", "POST"],
        ] as const) {
          const url = `http://127.0.0.1:${gateway.port}${path}`;
          for (const login of ["", "guest@example.test", "owner@example.test"]) {
            const r = await fetch(url, { method, headers: { host: "st.example.test", "tailscale-user-login": login } });
            if (ownerLogin && login === ownerLogin)
              expect(await r.json()).toEqual({ host: new URL(base).host, path });
            else expect(r.status).toBe(403);
          }
        }
      } finally { gateway.stop(true); }
    }
  } finally { backend.stop(true); }
});
