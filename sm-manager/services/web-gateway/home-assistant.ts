import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ConnectedDevice, Control, FloorLampLayout, SensorReading } from "../../packages/device-dashboard";

type Attributes = {
  friendly_name?: string;
  options?: string[];
  unit_of_measurement?: string;
  brightness?: number;
  rgb_color?: number[];
  color_mode?: string;
  effect?: string | null;
  color_temp_kelvin?: number;
  supported_color_modes?: string[];
  min_color_temp_kelvin?: number;
  max_color_temp_kelvin?: number;
  percentage?: number;
  percentage_step?: number;
  preset_mode?: string;
  preset_modes?: string[];
  supported_features?: number;
};
type State = { entity_id: string; state: string; attributes: Attributes; last_changed?: string };
type Entity = {
  entity_id: string;
  device_id: string | null;
  platform: string;
  unique_id: string;
  disabled_by: string | null;
};
type Device = { id: string; name: string; name_by_user?: string; model?: string };
type Member = Entity & { current?: State };
type Service = { domain: string; service: string; entity: string; field?: string };
type Binding = { control: Control; service: Service };
type BoundDevice = { card: ConnectedDevice; bindings: Binding[] };

const unavailable = (state?: string) => !state || state === "unavailable" || state === "unknown";
const domainOf = (e: Entity) => e.entity_id.split(".")[0]!;
const asHex = (rgb?: number[]) =>
  rgb?.length === 3 ? "#" + rgb.map((c) => c.toString(16).padStart(2, "0")).join("") : null;

export function dashboardDevices(devices: Device[], entities: Entity[], states: State[]): BoundDevice[] {
  const values = new Map(states.map((s) => [s.entity_id, s]));
  const members = new Map<string, Member[]>();
  for (const entity of entities) {
    if (!entity.device_id || entity.disabled_by || !["wiz", "vesync", "xiaomi_home"].includes(entity.platform))
      continue;
    const group = members.get(entity.device_id) ?? [];
    group.push({ ...entity, current: values.get(entity.entity_id) });
    members.set(entity.device_id, group);
  }
  const results: BoundDevice[] = [];
  for (const device of devices) {
    const group = members.get(device.id);
    if (!group) continue;
    const wiz = group.find((e) => e.platform === "wiz" && domainOf(e) === "light");
    const fan = group.find((e) => e.platform === "vesync" && domainOf(e) === "fan");
    // These integration IDs survive renaming an entity in Home Assistant.
    const suffix = (end: string) => group.find((e) => e.unique_id.endsWith(end));
    const washer = group.find(
      (e) =>
        e.platform === "xiaomi_home" &&
        e.unique_id.endsWith("_status_p_2_2") &&
        device.model?.includes(".washer."),
    );
    const main = wiz ?? fan ?? washer;
    if (!main) continue;
    const state = main.current?.state;
    const attrs = main.current?.attributes ?? {};
    const card: ConnectedDevice = {
      id: device.id,
      name: device.name_by_user || device.name || attrs.friendly_name || main.entity_id,
      kind: wiz ? "light" : fan ? "purifier" : "washer",
      status: unavailable(state) ? "Unavailable" : state!,
      available: !unavailable(state),
      readings: [],
      controls: [],
    };
    const bindings: Binding[] = [];
    function bind(control: Control, entity: Member | undefined, service: string, field?: string) {
      if (!entity?.current || entity.current.state === "unavailable") return;
      card.controls.push(control);
      bindings.push({ control, service: { domain: domainOf(entity), entity: entity.entity_id, service, field } });
    }
    function reading(label: string, entity: Member | undefined, target: SensorReading[] = card.readings) {
      const current = entity?.current;
      if (!current) return;
      const unit = current.attributes.unit_of_measurement;
      target.push({
        label,
        value: unavailable(current.state) ? "—" : [current.state, unit].filter(Boolean).join(" "),
        ...(current.last_changed && { lastChanged: current.last_changed }),
      });
    }
    if (wiz || fan) {
      bind({ kind: "power", key: "power", label: "Power", value: state === "on" }, main, "turn_on");
    }
    if (wiz) {
      const modes = attrs.supported_color_modes ?? [];
      const rgbModes = ["rgb", "rgbw", "rgbww", "hs", "xy"];
      const active = state === "on";
      const effect = active ? attrs.effect : null;
      const rgb = active && !effect && rgbModes.includes(attrs.color_mode ?? "") ? asHex(attrs.rgb_color) : null;
      const kelvin = active && !effect && attrs.color_mode === "color_temp" ? attrs.color_temp_kelvin : null;
      const displayColor = kelvin ? asHex(attrs.rgb_color) : rgb;
      if (displayColor) card.displayColor = displayColor;
      if (effect) card.readings.push({ label: "Scene", value: effect });
      else if (active && !rgb && !kelvin && modes.some((mode) => rgbModes.includes(mode) || mode === "color_temp"))
        card.readings.push({ label: "Colour", value: "Not reported" });
      if (modes.some((m) => m !== "onoff" && m !== "unknown")) {
        bind(
          {
            kind: "range",
            key: "brightness",
            label: "Brightness",
            unit: "%",
            min: 1,
            max: 100,
            step: 1,
            value: attrs.brightness == null ? null : Math.round((attrs.brightness / 255) * 100),
          },
          wiz,
          "turn_on",
          "brightness_pct",
        );
      }
      if (modes.includes("color_temp") && attrs.min_color_temp_kelvin && attrs.max_color_temp_kelvin) {
        bind(
          {
            kind: "range",
            key: "temperature",
            label: "White temperature",
            unit: "K",
            min: attrs.min_color_temp_kelvin,
            max: attrs.max_color_temp_kelvin,
            step: 1,
            value: kelvin ?? null,
          },
          wiz,
          "turn_on",
          "color_temp_kelvin",
        );
      }
      if (modes.some((m) => rgbModes.includes(m))) {
        bind({ kind: "color", key: "color", label: "Colour", value: rgb }, wiz, "turn_on", "rgb_color");
      }
    }
    if (fan) {
      reading("Air quality", suffix("-air-quality"));
      reading("PM2.5", suffix("-pm25"));
      reading("Filter life", suffix("-filter-life"));
      if ((attrs.supported_features ?? 0) & 1) {
        const speeds = Math.max(1, Math.min(100, Math.round(100 / (attrs.percentage_step || 1))));
        const options = Array.from({ length: speeds }, (_, i) => String(Math.round(((i + 1) * 100) / speeds)));
        bind(
          {
            kind: "choice",
            key: "speed",
            label: "Fan speed (%)",
            value: attrs.percentage ? String(attrs.percentage) : null,
            options,
          },
          fan,
          "set_percentage",
          "percentage",
        );
      }
      if (attrs.preset_modes?.length)
        bind(
          {
            kind: "choice",
            key: "preset",
            label: "Mode",
            options: attrs.preset_modes,
            value: attrs.preset_mode ?? null,
          },
          fan,
          "set_preset_mode",
          "preset_mode",
        );
    }
    if (washer) {
      const program = suffix("_mode_p_2_3");
      const active = state === "Busy" || state === "Paused";
      const editable =
        ["Off", "Idle", "Completed"].includes(state ?? "") &&
        program?.current?.attributes.options?.length &&
        !unavailable(program.current.state);
      if (!editable) reading("Program", program);
      if (active) {
        reading("Cycle stage", suffix("_run_status_p_2_11"));
        reading("Time left", suffix("_left_time_p_2_10"));
      }
      reading("Door", suffix("_door_state_p_2_9"));
      const consumption: SensorReading[] = [];
      reading("Electricity", suffix("_power_consumption_p_2_36"), consumption);
      const water = suffix("_water_consumption_p_2_35");
      reading(
        water?.current?.attributes.unit_of_measurement ? "Water" : "Water (unit unspecified)",
        water,
        consumption,
      );
      if (consumption.length) card.consumption = consumption;
      reading("Fault", suffix("_fault_p_2_4"));
      if (editable && program?.current?.attributes.options) {
        bind(
          {
            kind: "choice",
            key: "program",
            label: "Program",
            options: program.current.attributes.options,
            value: program.current.state,
          },
          program,
          "select_option",
          "option",
        );
      }
      if (["Off", "Idle", "Completed", "Paused"].includes(state ?? "")) {
        bind(
          { kind: "button", key: "start", label: state === "Paused" ? "Resume cycle" : "Start cycle" },
          suffix("_start_wash_a_2_2"),
          "press",
        );
      }
      if (state === "Busy")
        bind({ kind: "button", key: "pause", label: "Pause cycle" }, suffix("_pause_a_2_3"), "press");
      if (active)
        bind({ kind: "button", key: "stop", label: "Stop cycle" }, suffix("_stop_washing_a_2_1"), "press");
    }
    results.push({ card, bindings });
  }
  return results.sort((a, b) => a.card.name.localeCompare(b.card.name));
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function deviceCommand(
  devices: BoundDevice[],
  input: { device?: unknown; control?: unknown; value?: unknown },
) {
  const device = devices.find((d) => d.card.id === input.device);
  if (!device?.card.available) throw new RequestError(409, "Device is unavailable.");
  const binding = device.bindings.find((b) => b.control.key === input.control);
  if (!binding) throw new RequestError(409, "This control is unavailable in the current state.");
  const { control, service } = binding;
  let value = input.value;
  let name = service.service;
  const invalid = () => new RequestError(400, "Invalid control value.");
  switch (control.kind) {
    case "power":
      if (typeof value !== "boolean") throw invalid();
      name = value ? "turn_on" : "turn_off";
      break;
    case "range":
      if (typeof value !== "number" || !Number.isInteger(value) || value < control.min || value > control.max)
        throw invalid();
      break;
    case "choice":
      if (typeof value !== "string" || !control.options.includes(value)) throw invalid();
      if (service.field === "percentage") value = Number(value);
      break;
    case "color":
      if (typeof value !== "string" || !/^#[a-f0-9]{6}$/i.test(value)) throw invalid();
      value = [1, 3, 5].map((i) => parseInt((input.value as string).slice(i, i + 2), 16));
      break;
    case "button":
      if (value !== undefined) throw invalid();
      break;
  }
  return {
    type: "call_service",
    domain: service.domain,
    service: name,
    target: { entity_id: service.entity },
    service_data: service.field ? { [service.field]: value } : {},
  };
}

type CommandInput = Parameters<typeof deviceCommand>[1];

async function exchange(configPath: string, command?: CommandInput) {
  const { api_url, token } = JSON.parse(await readFile(configPath, "utf8"));
  const url = new URL(api_url);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    typeof token !== "string" ||
    !token
  )
    throw new Error("Invalid private Home Assistant configuration");
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.pathname = "/api/websocket";
  url.search = "";
  url.hash = "";
  return new Promise<ConnectedDevice[]>((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => fail(), 12000);
    let devices: Device[] | undefined, entities: Entity[] | undefined, states: State[] | undefined;
    function close() {
      clearTimeout(timer);
      ws.onclose = ws.onerror = ws.onmessage = null;
      ws.close();
    }
    function fail(error: unknown = new Error("Home Assistant connection failed")) {
      close();
      reject(error);
    }
    function complete(cards: ConnectedDevice[]) {
      close();
      resolve(cards);
    }
    ws.onerror = ws.onclose = () => fail();
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
        if (msg.type === "auth_invalid") return fail();
        if (msg.type === "auth_ok") {
          ["config/device_registry/list", "config/entity_registry/list", "get_states"].forEach((type, i) =>
            ws.send(JSON.stringify({ id: i + 1, type })),
          );
        }
        if (msg.type !== "result") return;
        if (!msg.success) {
          if (msg.id !== 4) return fail();
          const wizCommunicationError =
            msg.error?.translation_domain === "wiz" && msg.error.translation_key === "communication_error";
          return fail(
            new RequestError(
              502,
              wizCommunicationError
                ? "WiZ command failed. Check local control in the WiZ app’s Security settings."
                : "Home Assistant declined the command.",
            ),
          );
        }
        if (msg.id === 4) return complete([]);
        if (msg.id === 1) devices = msg.result;
        if (msg.id === 2) entities = msg.result;
        if (msg.id === 3) states = msg.result;
        if (!devices || !entities || !states) return;
        const dashboard = dashboardDevices(devices, entities, states);
        if (command) ws.send(JSON.stringify({ id: 4, ...deviceCommand(dashboard, command) }));
        else complete(dashboard.map((d) => d.card));
      } catch (error) {
        fail(error);
      }
    };
  });
}

function isBulbOrder(value: unknown): value is FloorLampLayout["bulbs"] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    new Set(value).size === 3 &&
    value.every((id) => typeof id === "string" && id.length > 0)
  );
}

async function readLamp(path: string): Promise<FloorLampLayout | undefined> {
  try {
    const lamp = JSON.parse(await readFile(path, "utf8"));
    if (!isBulbOrder(lamp?.bulbs)) throw new Error("Invalid floor lamp layout");
    return { bulbs: lamp.bulbs, arranged: lamp.arranged === true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function arrangeLamp(path: string, order: unknown) {
  const current = await readLamp(path);
  if (!current || !isBulbOrder(order) || !order.every((id) => current.bulbs.includes(id)))
    throw new RequestError(409, "Choose each of the three lamp bulbs once.");
  const temporary = path + "." + crypto.randomUUID();
  try {
    await writeFile(temporary, JSON.stringify({ bulbs: order, arranged: true }) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function deviceDashboardRequest(
  request: Request,
  configPath = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "stapp", "homeassistant.json"),
) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { "cache-control": "no-store" } });
  try {
    const lampPath = join(dirname(configPath), "device-dashboard-lamp.json");
    if (request.method === "GET") {
      const [devices, floorLamp] = await Promise.all([exchange(configPath), readLamp(lampPath)]);
      return json({ devices, floorLamp });
    }
    if (request.method !== "POST") return json({ error: "Use GET or POST." }, 405);
    if (
      request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      request.headers.get("x-st-device-control") !== "1"
    )
      return json({ error: "Expected a device control request." }, 400);
    const reader = request.body?.getReader();
    if (!reader) return json({ error: "Missing device command." }, 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2048) {
        void reader.cancel();
        return json({ error: "Device command is too large." }, 413);
      }
      chunks.push(value);
    }
    let body: (CommandInput & { lampOrder?: unknown }) | null;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return json({ error: "Invalid JSON." }, 400);
    }
    if (body && typeof body === "object" && "lampOrder" in body) {
      await arrangeLamp(lampPath, body.lampOrder);
      return json({ accepted: true });
    }
    if (!body || typeof body !== "object" || typeof body.device !== "string" || typeof body.control !== "string")
      return json({ error: "Invalid device control." }, 400);
    await exchange(configPath, body);
    return json({ accepted: true });
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    return json(
      {
        error:
          request.method === "POST"
            ? "Could not confirm the command. Refresh to check the device."
            : "Home Assistant is unavailable. Check its connection and try again.",
      },
      503,
    );
  }
}
