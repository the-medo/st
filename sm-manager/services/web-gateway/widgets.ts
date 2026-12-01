import type { GatewayConfig } from "./gateway";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

// A browser may omit Content-Length on HTTP/2. Enforce the limit on the bytes read.
async function smallJson(request: Request, limit: number): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > limit || !request.body) return null;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (length + value.length > limit) { await reader.cancel(); return null; }
      bytes.set(value, length);
      length += value.length;
    }
    const value = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length)));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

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
  const browserPreview = path === "/api/task-date";
  if (browserPreview ? (!config.ownerLogin || (!config.ownerAuth || atIdentity) && !owner) :
      (!atIdentity || !owner || request.headers.get("x-st-widget") !== "1")) {
    return json({ error: "Owner connection required" }, 403);
  }
  if (!config.stappOrigin || !config.stappToken) return json({error: "Planner unavailable"}, 503);
  const read = path === "/api/widgets/planner" && request.method === "GET";
  const complete = path === "/api/widgets/complete" && request.method === "POST";
  const create = path === "/api/widgets/tasks" && request.method === "POST";
  const preview = (path === "/api/widgets/task-date" || browserPreview) && request.method === "POST";
  if (!read && !complete && !create && !preview) return json({error: "Unknown operation"}, 404);
  let body: string | undefined;
  if (!read) {
    const input = await smallJson(request, complete ? 4096 : 32768);
    if (!input) return json({error: "Expected a small JSON object"}, 400);
    if (!preview && (typeof input.key !== "string" || !/^[a-f0-9-]{36}$/i.test(input.key))) return json({error: "Invalid request"}, 400);
    if (complete) {
      if (typeof input.id !== "string" || typeof input.version !== "string") return json({error: "Invalid completion"}, 400);
      body = JSON.stringify({action: "complete", args: {id: input.id, version: input.version}, idempotency_key: input.key});
    } else {
      if (typeof input.title !== "string" || input.title.length > 8000 || typeof input.zone !== "string") return json({error: "Invalid task title or zone"}, 400);
      const {title, zone, due, deadline, project_id, priority, location, body: notes, recurrence} = input;
      body = preview ? JSON.stringify({action: "parse_task", args: {title, zone}}) :
        JSON.stringify({action: "save", args: {kind: "task", title, zone, due, deadline, project_id, priority, location,
          body: notes ?? "", recurrence, parse_dates: false}, idempotency_key: input.key});
    }
  }
  try {
    const result = await fetch(new URL("/api/planner", config.stappOrigin), {
      method: read ? "GET" : "POST", body, redirect: "error", signal: AbortSignal.timeout(18000),
      headers: {authorization: "Bearer " + config.stappToken, "content-type": "application/json"},
    });
    if (!result.ok) return json({error: result.status === 409 ? "Task changed. Refresh before trying again." : "Planner request failed"}, result.status);
    if (preview) return json(await result.json());
    if (complete || create) return json({ok: true});
    const { records, projects } = await result.json() as {records?: unknown; projects?: unknown};
    if (!Array.isArray(records)) throw new Error("Missing planner records");
    return json({projects: Array.isArray(projects) ? projects.map(({id, title}) => ({id, title})) : [], records: records.filter(r => !r.done && (r.kind === "task" || r.kind === "event"))
      .map(({id, kind, title, version, due, starts, ends, zone, web_uid, web_calendar, calendar_color, all_day, priority, recurrence, recurrence_rule}) =>
        ({id, kind, title, version, due, starts, ends, zone, web_uid, web_calendar, calendar_color, all_day, priority,
          recurring: kind === "task" ? Boolean(recurrence || recurrence_rule) : undefined}))});
  } catch {
    return json({error: "Planner temporarily unavailable"}, 503);
  }
}
