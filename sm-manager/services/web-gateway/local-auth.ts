import { timingSafeEqual } from "node:crypto";

export type LocalAuth = { cli: string; assistant: string; health: string };

export function validateLocalAuth(keys: LocalAuth, monitor?: string) {
  const values = [keys.cli, keys.assistant, keys.health, monitor];
  if (new Set(values).size !== values.length ||
      values.some(key => typeof key !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(key)))
    throw new Error("Provide distinct private credentials for local clients and the monitor");
}

function matches(value: string, key: string) {
  const bytes = Buffer.from(value);
  return bytes.length === key.length && timingSafeEqual(bytes, Buffer.from(key));
}

const health = new Set(["/api/health", "/api/gateway-health", "/agents/api/health?scope=bridge"]);
const assistantReads = new Set([
  "/api/snapshot", "/api/dbs", "/api/air-quality", "/api/shopping/categories",
]);
const cliReads = new Set([
  "/api/snapshot", "/api/night-mode", "/api/agent-token-activity",
  "/agents/api/machines", "/agents/api/medo/mobile",
]);
const agentRead = /^\/agents\/api\/(?:machines\/[\w.-]+\/)?(?:agents|session|pane\/(?:read|conversation|plan|tasks|omo-tasks|prompt)|medo\/conversation)$/;
const agentWrite = /^\/agents\/api\/(?:machines\/[\w.-]+\/)?(?:workspace\/create|pane\/(?:input|keys|prompt\/answer)|agent\/rename)$/;

// Local callers never acquire a browser session or an unrestricted proxy.
// Keep this allowlist in sync with console_cli.py, capabilities.py, lamp.py and updater.py.
export function authorizedLocal(request: Request, url: URL, keys: LocalAuth) {
  const value = request.headers.get("x-st-local") ?? "";
  if (!value || request.headers.has("upgrade") || request.headers.has("sec-fetch-site"))
    return false;
  const get = request.method === "GET", post = request.method === "POST";
  const path = url.pathname;
  if (matches(value, keys.health)) return get && health.has(path + url.search);
  if (matches(value, keys.assistant))
    return (get && assistantReads.has(path)) || (post && path === "/api/shopping/category-action") ||
      // STapp's floor lamp adapter (stapp/runtime/lamp.py), for the living-room TV.
      ((get || post) && path === "/api/device-dashboard");
  if (!matches(value, keys.cli)) return false;
  if (get)
    return cliReads.has(path) || agentRead.test(path) || /^\/api\/cleanup-plan\/[\w.-]+$/.test(path);
  return post && (path === "/api/night-mode" || path === "/agents/api/medo/mobile" || agentWrite.test(path));
}
