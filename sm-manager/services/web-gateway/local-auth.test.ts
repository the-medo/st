import { expect, test } from "bun:test";
import { createGateway } from "./gateway";
import { validateLocalAuth } from "./local-auth";

const keys = {cli: "a".repeat(48), assistant: "b".repeat(48), health: "c".repeat(48)};
const monitor = "d".repeat(48);

test("rejects incomplete or shared credentials", () => {
  expect(() => validateLocalAuth(keys, keys.cli)).toThrow();
  expect(() => validateLocalAuth({...keys, assistant: ""}, monitor)).toThrow();
  expect(() => validateLocalAuth(keys, undefined)).toThrow();
});

test("production local API clients have disjoint permissions and browser sign-in uses HTTPS", async () => {
  const upstream = Bun.serve({hostname: "127.0.0.1", port: 0, fetch(request) {
    return Response.json({
      monitor: request.headers.get("x-st-monitor"),
      local: request.headers.get("x-st-local"),
      agents: request.headers.get("authorization"),
    });
  }});
  const base = "http://127.0.0.1:" + upstream.port;
  const gateway = createGateway({
    port: 0, publicOrigin: "https://console.example.test",
    ownerLogin: "owner@example.test", localAuth: keys, monitorToken: monitor,
    ownerAuth: {origin: "https://identity.example.test", sessionSecret: "z".repeat(48)},
    ovisToken: "fixture-bridge", ovisOrigin: base, monitorOrigin: base,
  });
  const call = (path: string, key = "", method = "GET", headers: Record<string,string> = {}) =>
    fetch("http://127.0.0.1:" + gateway.port + path, {redirect:"manual", method,
      headers: {"x-st-local": key, "x-st-monitor": "untrusted", ...headers}});
  try {
    for (const path of ["/api/snapshot", "/agents/api/session", "/agents/ws", "/notes/api/items",
                        "/api/health", "/_st/auth/login", "/api/recent-conversations"]) {
      expect((await call(path)).status).toBe(401);
      expect((await call(path, "invalid", "GET", {"tailscale-user-login":"owner@example.test"})).status).toBe(401);
    }
    const nav = await call("/agents?open=1", "", "GET", {accept:"text/html"});
    expect(nav.status).toBe(302);
    expect(nav.headers.get("location")).toBe("https://console.example.test/agents?open=1");
    expect(nav.headers.has("set-cookie")).toBe(false);
    expect((await call("/api/snapshot", keys.cli, "GET", {"sec-fetch-site":"same-origin"})).status).toBe(401);
    expect((await call("/api/snapshot", keys.cli, "GET", {host:"console.example.test"})).status).toBe(401);
    for (const path of ["/api/health", "/api/gateway-health", "/agents/api/health?scope=bridge"])
      expect((await call(path, keys.health)).status).toBe(200);
    for (const path of ["/agents/api/health", "/api/snapshot", "/api/health?extra=1"])
      expect((await call(path, keys.health)).status).toBe(401);
    expect((await call("/api/snapshot", keys.assistant, "POST")).status).toBe(401);
    expect((await call("/api/shopping/category-action", keys.assistant, "POST")).status).toBe(200);
    expect((await call("/api/night-mode", keys.assistant)).status).toBe(401);
    // The floor lamp: only the assistant credential reaches the device dashboard (no Home Assistant here).
    expect((await call("/api/device-dashboard", keys.assistant)).status).not.toBe(401);
    expect((await call("/api/device-dashboard", keys.assistant, "POST")).status).not.toBe(401);
    expect((await call("/api/device-dashboard", keys.cli)).status).toBe(401);
    expect((await call("/api/device-dashboard", keys.health)).status).toBe(401);
    expect((await call("/api/device-dashboard")).status).toBe(401);
    expect((await call("/api/night-mode", keys.cli, "POST")).status).toBe(200);
    expect((await call("/agents/api/pane/input", keys.assistant, "POST")).status).toBe(401);
    expect((await call("/agents/api/pane/input", keys.cli, "POST")).status).toBe(200);
    expect((await call("/agents/api/machines/test/session", keys.cli)).status).toBe(200);
    expect((await call("/agents/api/workspace/create", keys.cli)).status).toBe(401);
    expect((await call("/agents/ws", keys.cli)).status).toBe(401);
    expect(await (await call("/api/snapshot", keys.assistant)).json()).toEqual({monitor, local:null, agents:null});
    expect(await (await call("/agents/api/session", keys.cli)).json()).toEqual({
      monitor:null, local:null, agents:"Bearer fixture-bridge",
    });
  } finally { gateway.stop(true); upstream.stop(true); }
});
