import type { GatewayConfig } from "./gateway";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The native client uses the owner's existing Tailscale identity. The browser
 * destination can be a different (vanity) origin with its own Chrome session. */
export async function widgetRequest(request: Request, config: GatewayConfig) {
  const identity = new URL(config.ownerAuth?.origin ?? config.publicOrigin);
  const path = new URL(request.url).pathname;
  const atIdentity = request.headers.get("host") === identity.host;
  const owner = !!config.ownerLogin && request.headers.get("tailscale-user-login")?.toLowerCase() === config.ownerLogin.toLowerCase();
  if (path === "/api/widgets/connection" && request.method === "GET") {
    if (!config.ownerLogin || (!config.ownerAuth || atIdentity) && !owner) return json({error: "Owner required"}, 403);
    return json({ api: identity.origin, web: new URL(config.publicOrigin).origin });
  }
  if (!atIdentity || !owner || request.headers.get("x-st-widget") !== "1") {
    return json({ error: "Connect through the owner's Tailscale connection" }, 403);
  }
  if (!config.stappOrigin || !config.stappToken) return json({error: "Planner unavailable"}, 503);
  const read = path === "/api/widgets/planner" && request.method === "GET";
  const complete = path === "/api/widgets/complete" && request.method === "POST";
  if (!read && !complete) return json({error: "Unknown widget operation"}, 404);
  let body: string | undefined;
  if (complete) {
    if (!request.headers.get("content-type")?.startsWith("application/json") ||
        Number(request.headers.get("content-length") ?? Infinity) > 4096) return json({error: "Expected a small completion"}, 400);
    const input = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!input || typeof input.id !== "string" || typeof input.version !== "string" ||
        typeof input.key !== "string" || !/^[a-f0-9-]{36}$/i.test(input.key)) return json({error: "Invalid completion"}, 400);
    body = JSON.stringify({action: "complete", args: {id: input.id, version: input.version}, idempotency_key: input.key});
  }
  try {
    const result = await fetch(new URL("/api/planner", config.stappOrigin), {
      method: read ? "GET" : "POST", body, redirect: "error", signal: AbortSignal.timeout(18000),
      headers: {authorization: "Bearer " + config.stappToken, "content-type": "application/json"},
    });
    if (!result.ok) return json({error: result.status === 409 ? "Task changed. Refresh before trying again." : "Planner request failed"}, result.status);
    if (complete) return json({ok: true});
    const { records } = await result.json() as {records?: unknown};
    if (!Array.isArray(records)) throw new Error("Missing planner records");
    return json({records: records.filter(r => !r.done && (r.kind === "task" || r.kind === "event"))
      .map(({id, kind, title, version, due, starts, ends, zone, web_uid, web_calendar, all_day}) =>
        ({id, kind, title, version, due, starts, ends, zone, web_uid, web_calendar, all_day}))});
  } catch {
    return json({error: "Planner temporarily unavailable"}, 503);
  }
}
