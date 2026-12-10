import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dashboardDevices, deviceCommand, deviceDashboardRequest } from "./home-assistant";
import { createGateway } from "./gateway";

const devices = [
  { id: "bulb", name: "Spot" },
  { id: "fan", name: "Purifier" },
  { id: "washer", name: "Washer", model: "example.washer.test" },
];
function entity(device_id: string, platform: string, entity_id: string, unique_id = entity_id) {
  return { device_id, platform, entity_id, unique_id, disabled_by: null };
}
const entities = [
  entity("bulb", "wiz", "light.spot"),
  entity("fan", "vesync", "fan.purifier"),
  entity("washer", "xiaomi_home", "sensor.renamed", "example_status_p_2_2"),
  entity("washer", "xiaomi_home", "select.cycle", "example_mode_p_2_3"),
  entity("washer", "xiaomi_home", "sensor.time", "example_left_time_p_2_10"),
  entity("washer", "xiaomi_home", "button.start", "example_start_wash_a_2_2"),
  entity("washer", "xiaomi_home", "button.pause", "example_pause_a_2_3"),
  entity("washer", "xiaomi_home", "button.stop", "example_stop_washing_a_2_1"),
];
function snapshot(washer = "Off") {
  return [
    {
      entity_id: "light.spot",
      state: "on",
      attributes: {
        supported_color_modes: ["rgbw", "color_temp"],
        brightness: 128,
        min_color_temp_kelvin: 2200,
        max_color_temp_kelvin: 6500,
      },
    },
    {
      entity_id: "fan.purifier",
      state: "on",
      attributes: { supported_features: 57, percentage: 50, percentage_step: 25, preset_modes: ["auto", "sleep"] },
    },
    { entity_id: "sensor.renamed", state: washer, attributes: {} },
    { entity_id: "select.cycle", state: "Quick", attributes: { options: ["Quick", "Cotton"] } },
    { entity_id: "sensor.time", state: "20", attributes: { unit_of_measurement: "min" } },
    ...["start", "pause", "stop"].map((b) => ({ entity_id: "button." + b, state: "unknown", attributes: {} })),
  ];
}
test("maps device capabilities, renamed entities and washer controls to current state", () => {
  const view = dashboardDevices(devices, entities, snapshot());
  const command = (device: string, control: string, value?: unknown) =>
    deviceCommand(view, { device, control, value });
  expect(command("bulb", "brightness", 20).service_data).toEqual({ brightness_pct: 20 });
  expect(command("bulb", "color", "#123456").service_data).toEqual({ rgb_color: [18, 52, 86] });
  expect(command("bulb", "temperature", 3000).service_data).toEqual({ color_temp_kelvin: 3000 });
  expect(command("fan", "speed", "50").service_data).toEqual({ percentage: 50 });
  expect(command("fan", "preset", "sleep").service_data).toEqual({ preset_mode: "sleep" });
  expect(command("washer", "program", "Cotton").target).toEqual({ entity_id: "select.cycle" });
  expect(command("washer", "start").service).toBe("press");
  expect(view.find((d) => d.card.id === "washer")?.card.readings.some((r) => r.label === "Time left")).toBe(false);
  expect(() => command("washer", "pause")).toThrow();
  expect(() => command("bulb", "temperature", 10000)).toThrow();
  expect(() => command("fan", "speed", "33")).toThrow();
  expect(() => command("fan", "preset", "boost")).toThrow();
  expect(() => command("other", "power", false)).toThrow();
  const running = dashboardDevices(devices, entities, snapshot("Busy"));
  expect(running.find((d) => d.card.id === "washer")?.card.readings).toContainEqual({
    label: "Time left",
    value: "20 min",
  });
  expect(deviceCommand(running, { device: "washer", control: "pause" }).target.entity_id).toBe("button.pause");
  expect(() => deviceCommand(running, { device: "washer", control: "start" })).toThrow();
  const offline = dashboardDevices(devices, entities, snapshot("unavailable"));
  expect(() => deviceCommand(offline, { device: "washer", control: "start" })).toThrow();
});

test("household gateway reads HA and sends only the selected device command", async () => {
  const calls: unknown[] = [];
  const ha = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      if (server.upgrade(request)) return;
      return new Response(null, { status: 404 });
    },
    websocket: {
      open(ws) {
        ws.send(JSON.stringify({ type: "auth_required" }));
      },
      message(ws, raw) {
        const m = JSON.parse(String(raw));
        if (m.type === "auth") {
          ws.send(JSON.stringify({ type: m.access_token === "fixture-token" ? "auth_ok" : "auth_invalid" }));
          return;
        }
        const result =
          m.type === "get_states" ? snapshot() : m.type === "config/entity_registry/list" ? entities : devices;
        if (m.type === "call_service") calls.push(m);
        ws.send(JSON.stringify({ id: m.id, type: "result", success: true, result }));
      },
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "st-device-test-"));
  const file = join(dir, "ha.json");
  const upstream = `http://127.0.0.1:${ha.port}`;
  writeFileSync(file, JSON.stringify({ api_url: upstream, token: "fixture-token" }), { mode: 0o600 });
  const gateway = createGateway({
    publicOrigin: "https://preview.example.test",
    monitorOrigin: upstream,
    ovisOrigin: upstream,
    port: 0,
    homeAssistantConfigPath: file,
    ownerLogin: "owner@example.test",
  });
  const url = `http://127.0.0.1:${gateway.port}/api/device-dashboard`;
  const send = (control: string, value: unknown, extra = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-st-device-control": "1", ...extra },
      body: JSON.stringify({ device: "bulb", control, value }),
    });
  try {
    const overview = (await (await fetch(url)).json()) as { devices: unknown[] };
    expect(overview.devices).toHaveLength(3);
    expect((await send("power", false, { host: "preview.example.test" })).status).toBe(403);
    expect((await send("power", false, { origin: "https://elsewhere.test" })).status).toBe(403);
    expect((await send("fake", true)).status).toBe(409);
    expect(calls).toHaveLength(0);
    expect((await send("power", false)).status).toBe(200);
    expect(calls).toEqual([
      {
        id: 4,
        type: "call_service",
        domain: "light",
        service: "turn_off",
        target: { entity_id: "light.spot" },
        service_data: {},
      },
    ]);
    expect((await deviceDashboardRequest(new Request(url), join(dir, "missing"))).status).toBe(503);
  } finally {
    gateway.stop(true);
    ha.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
