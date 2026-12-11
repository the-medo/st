import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { watchLamp } from "./lamp-events";

test("Home Assistant subscription refreshes only for mapped light transitions, coalesces bursts and stops", async () => {
  let entity = "light.top", initial = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
    fetch(req, server) { if (server.upgrade(req)) return; return new Response(null, {status: 404}); },
    websocket: {
      open(ws) { ws.subscribe("events"); ws.send(JSON.stringify({type: "auth_required"})); },
      message(ws, raw) {
        const m = JSON.parse(String(raw));
        if (m.type === "auth") { ws.send(JSON.stringify({type: m.access_token === "fixture" ? "auth_ok" : "auth_invalid"})); return; }
        const result = m.type === "config/entity_registry/list"
          ? [{entity_id: entity, platform: "wiz", device_id: "a"}, {entity_id: "light.other", platform: "wiz", device_id: "d"}]
          : null;
        ws.send(JSON.stringify({id: m.id, type: "result", success: true, result}));
      },
    },
  });
  const dir = mkdtempSync(join(tmpdir(), "st-lamp-events-"));
  const file = join(dir, "ha.json");
  writeFileSync(file, JSON.stringify({api_url: server.url.origin, token: "fixture"}));
  writeFileSync(join(dir, "device-dashboard-lamp.json"), JSON.stringify({bulbs: ["a","b","c"]}));
  const controller = new AbortController();
  const running = watchLamp(controller.signal, () => { initial++; }, file);
  const event = (id: number, data: object) => server.publish("events", JSON.stringify({type: "event", id, event: {data}}));
  const change = (name: string, from: string, to: string) => event(1, {entity_id: name, old_state:{state:from}, new_state:{state:to}});
  const waitForCount = async (count: number) => {
    const until = Date.now()+1800;
    while(initial < count && Date.now()<until) await Bun.sleep(20);
    expect(initial).toBe(count);
  };
  try {
    await waitForCount(1); // reconcile after connect or reconnect
    change("light.other","off","on"); change(entity,"on","on");
    await Bun.sleep(450);
    expect(initial).toBe(1);
    change(entity,"off","on"); change(entity,"on","off"); change(entity,"off","unavailable");
    await waitForCount(2);
    entity = "light.renamed";
    event(2, {entity_id: entity});
    await waitForCount(3);
    change("light.top","off","on");
    await Bun.sleep(450);
    expect(initial).toBe(3);
    change(entity,"unavailable","on");
    controller.abort(); await running;
    await Bun.sleep(450);
    expect(initial).toBe(3);
  } finally { controller.abort(); server.stop(true); rmSync(dir,{recursive:true,force:true}); }
});
