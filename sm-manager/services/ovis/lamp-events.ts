import { dirname, join } from "node:path";
import { homeAssistantConfigPath, homeAssistantConnection, readLamp } from "../../packages/home-assistant-connection";

// Keep one local subscription while at least one phone has the lamp widget.
// When the socket closes, MobileMode's timer reconnects and refreshes the phones.
export async function watchLamp(signal: AbortSignal, refresh: () => void, configPath = homeAssistantConfigPath()) {
  const [connection, layout] = await Promise.all([
    homeAssistantConnection(configPath), readLamp(join(dirname(configPath), "device-dashboard-lamp.json")),
  ]);
  if (signal.aborted || !layout) return;
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(connection.url);
    let nextId = 3, registryId = 0, lastReply = Date.now();
    let entities: Set<string> | undefined;
    let batch: ReturnType<typeof setTimeout>;
    const send = (msg: object) => ws.send(JSON.stringify(msg));
    const registry = () => { registryId = nextId++; send({ id: registryId, type: "config/entity_registry/list" }); };
    const changed = () => {
      clearTimeout(batch);
      batch = setTimeout(refresh, 400);
    };
    const heartbeat = setInterval(() => {
      if (Date.now() - lastReply > 60_000) close();
      else if (entities) send({ id: nextId++, type: "ping" });
    }, 30_000);
    function close() {
      signal.removeEventListener("abort", close);
      clearInterval(heartbeat);
      clearTimeout(batch);
      ws.onclose = ws.onerror = ws.onmessage = null;
      ws.close();
      resolve();
    }
    signal.addEventListener("abort", close, { once: true });
    ws.onerror = ws.onclose = close;
    ws.onmessage = ({ data }) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.type === "auth_required") send({ type: "auth", access_token: connection.token });
        if (msg.type === "auth_invalid" || (msg.type === "result" && !msg.success)) return close();
        if (msg.type === "auth_ok") {
          send({ id: 1, type: "subscribe_events", event_type: "state_changed" });
          send({ id: 2, type: "subscribe_events", event_type: "entity_registry_updated" });
          registry();
        }
        if (msg.type === "result" && msg.id === registryId) {
          const next = new Set<string>();
          for (const entity of msg.result) {
            if (layout.bulbs.includes(entity.device_id) && entity.platform === "wiz" && entity.entity_id.startsWith("light."))
              next.add(entity.entity_id);
          }
          const previous = entities;
          if (!previous || next.size !== previous.size || [...next].some(id => !previous.has(id))) changed();
          entities = next;
        }
        if (msg.type === "pong" || msg.type === "result") lastReply = Date.now();
        if (msg.type !== "event") return;
        const event = msg.event.data;
        if (msg.id === 2 && event.entity_id?.startsWith("light.")) registry();
        if (msg.id === 1 && entities?.has(event.entity_id) && event.old_state?.state !== event.new_state?.state) changed();
      } catch { close(); }
    };
  });
}
