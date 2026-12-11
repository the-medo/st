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
  expect(view.find((d) => d.card.id === "bulb")?.card.controls.find((c) => c.key === "brightness")).toMatchObject({
    min: 0,
    max: 100,
  });
  expect(command("bulb", "brightness", 0)).toMatchObject({
    service: "turn_off",
    target: { entity_id: "light.spot" },
    service_data: {},
  });
  expect(command("bulb", "toggle")).toMatchObject({ service: "toggle", target: { entity_id: "light.spot" }, service_data: {} });
  expect(() => command("bulb", "toggle", true)).toThrow();
  expect(() => command("fan", "toggle")).toThrow();
  expect(command("bulb", "brightness", 1).service_data).toEqual({ brightness_pct: 1 });
  expect(command("bulb", "brightness", 100).service_data).toEqual({ brightness_pct: 100 });
  expect(() => command("bulb", "brightness", -1)).toThrow();
  expect(() => command("bulb", "brightness", 101)).toThrow();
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

test("WiZ scenes and white temperatures take precedence over derived RGB values", () => {
  function bulb(
    attributes: { color_mode: string; rgb_color?: number[]; effect?: string; color_temp_kelvin?: number },
    state = "on",
  ) {
    const states = snapshot().map((current) =>
      current.entity_id === "light.spot"
        ? { ...current, state, attributes: { ...current.attributes, ...attributes } }
        : current,
    );
    return dashboardDevices(devices, entities, states).find((d) => d.card.id === "bulb")!.card;
  }
  const reportedValue = (card: ReturnType<typeof bulb>, key: string) => card.controls.find((c) => c.key === key);
  const scene = bulb({ color_mode: "brightness", effect: "Relax", rgb_color: [1, 2, 3] });
  expect(scene.displayColor).toBeUndefined();
  expect(scene.readings).toContainEqual({ label: "Scene", value: "Relax" });
  expect(reportedValue(scene, "color")).toMatchObject({ value: null });
  expect(reportedValue(scene, "temperature")).toMatchObject({ value: null });
  const white = bulb({ color_mode: "color_temp", color_temp_kelvin: 2800, rgb_color: [255, 255, 255] });
  expect(white.displayColor).toBe("#ffffff");
  expect(reportedValue(white, "color")).toMatchObject({ value: null });
  expect(reportedValue(white, "temperature")).toMatchObject({ value: 2800 });
  const custom = bulb({ color_mode: "rgbw", rgb_color: [30, 50, 90] });
  expect(custom.displayColor).toBe("#1e325a");
  expect(reportedValue(custom, "color")).toMatchObject({ value: "#1e325a" });
  expect(bulb({ color_mode: "brightness" }).readings).toContainEqual({ label: "Colour", value: "Not reported" });
  expect(bulb({ color_mode: "brightness", effect: "Relax" }, "off").readings).toEqual([]);
});

test("washer readings preserve the source units and change times independently", () => {
  const meterEntities = [
    entity("washer", "xiaomi_home", "sensor.energy", "example_power_consumption_p_2_36"),
    entity("washer", "xiaomi_home", "sensor.water", "example_water_consumption_p_2_35"),
  ];
  const energy = {
    entity_id: "sensor.energy",
    state: "1.25",
    attributes: { unit_of_measurement: "kWh" },
    last_changed: "2025-01-03T11:00:00Z",
  };
  const water = { entity_id: "sensor.water", state: "48", attributes: {}, last_changed: "2025-01-03T11:01:00Z" };
  function meters(waterAttributes: { unit_of_measurement?: string }) {
    return dashboardDevices(
      devices,
      [...entities, ...meterEntities],
      [...snapshot(), energy, { ...water, attributes: waterAttributes }],
    ).find((d) => d.card.id === "washer")!.card.consumption;
  }
  expect(meters({})).toEqual([
    { label: "Electricity", value: "1.25 kWh", lastChanged: energy.last_changed },
    { label: "Water (unit unspecified)", value: "48", lastChanged: water.last_changed },
  ]);
  expect(meters({ unit_of_measurement: "L" })?.[1]).toMatchObject({ label: "Water", value: "48 L" });
});

test("household gateway reads HA and sends only the selected device command", async () => {
  const calls: unknown[] = [];
  let rejectWizCommand = false;
  let lightState = "on";
  let lightBrightness = 128;
  let lightUpdated = Date.now() - 60000;
  const states = () =>
    snapshot().map((s) =>
      s.entity_id === "light.spot"
        ? {
            ...s,
            state: lightState,
            last_updated: new Date(lightUpdated).toISOString(),
            attributes: { ...s.attributes, brightness: lightState === "on" ? lightBrightness : undefined },
          }
        : s,
    );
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
          m.type === "get_states" ? states() : m.type === "config/entity_registry/list" ? entities : devices;
        if (m.type === "call_service") {
          calls.push(m);
          if (rejectWizCommand) {
            ws.send(
              JSON.stringify({
                id: m.id,
                type: "result",
                success: false,
                error: {
                  code: "home_assistant_error",
                  translation_domain: "wiz",
                  translation_key: "communication_error",
                },
              }),
            );
            return;
          }
        }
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
    writeFileSync(
      join(dir, "device-dashboard-lamp.json"),
      JSON.stringify({ bulbs: ["bulb", "b", "c"], arranged: false }),
    );
    const reorder = (lampOrder: string[]) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-st-device-control": "1" },
        body: JSON.stringify({ lampOrder }),
      });
    expect((await reorder(["bulb", "bulb", "b"])).status).toBe(409);
    expect((await reorder(["bulb", "b", "fan"])).status).toBe(409);
    expect((await reorder(["c", "b", "bulb"])).status).toBe(200);
    expect(((await (await fetch(url)).json()) as { floorLamp: unknown }).floorLamp).toEqual({
      bulbs: ["c", "b", "bulb"],
      arranged: true,
    });
    expect(calls).toHaveLength(1);
    rejectWizCommand = true;
    const rejected = await send("power", true);
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toMatchObject({ error: expect.stringContaining("WiZ app’s Security settings") });
    const brightness = async () => {
      const current = (await (await fetch(url)).json()) as {
        devices: { id: string; controls: { key: string; value: unknown }[] }[];
      };
      return current.devices.find((d) => d.id === "bulb")?.controls.find((c) => c.key === "brightness")?.value;
    };
    lightState = "off";
    expect(await brightness()).toBe(50);
    expect((await send("brightness", 0)).status).toBe(502);
    expect(await brightness()).toBe(50);
    rejectWizCommand = false;
    expect((await send("brightness", 0)).status).toBe(200);
    expect(await brightness()).toBe(0);
    // A late pre-command poll must not replace the explicit zero.
    lightState = "on";
    expect(await brightness()).toBe(0);
    lightState = "off";
    expect(await brightness()).toBe(0);
    expect((await send("power", true)).status).toBe(200);
    lightState = "on";
    lightUpdated = Date.now();
    expect(await brightness()).toBe(50);
    expect((await send("brightness", 100)).status).toBe(200);
    lightBrightness = 255;
    lightUpdated = Date.now();
    expect(await brightness()).toBe(100);
    expect((await send("power", false)).status).toBe(200);
    lightState = "off";
    expect(await brightness()).toBe(100);
    expect((await deviceDashboardRequest(new Request(url), join(dir, "missing"))).status).toBe(503);
  } finally {
    gateway.stop(true);
    ha.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
});
