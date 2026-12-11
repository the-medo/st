import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writePrivateState } from "../../integrations/ovis/app/server/private-state";
import type { PushPayload } from "../../integrations/ovis/app/shared/push";

export type FirebaseConfig = { projectId: string; applicationId: string; senderId: string; apiKey: string };
type Credentials = { project_id: string; client_email: string; private_key: string };
type Device = { id: string; token: string; projectId: string; alerts?: boolean; lamp?: boolean };
type LampRefresh = { kind: "lamp-refresh" };
export type NativePushOptions = {
  configPath?: string;
  credentialsPath?: string;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
};
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id);
const validToken = (token: unknown): token is string => typeof token === "string" && /^[A-Za-z0-9_:\-]{32,4096}$/.test(token);

async function smallBody(request: Request): Promise<any> {
  if (!request.headers.get("content-type")?.startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 8192) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch { return null; }
  finally { reader.releaseLock(); }
}

/** FCM credentials stay on the server. Only Firebase's Android client options
 * and this installation's registration token cross the authenticated tailnet API. */
export class NativePush {
  private readonly path: string;
  private readonly request: typeof fetch;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly config: FirebaseConfig | null;
  private readonly credentials: Credentials | null;
  private devices: Device[] = [];
  private access?: { token: string; expires: number };
  private authorizing?: Promise<string>;
  private failure: string | null = null;

  constructor(directory: string, options: NativePushOptions = {}) {
    this.path = join(directory, "android-devices.json");
    this.request = options.fetch ?? fetch;
    this.wait = options.wait ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    let config: FirebaseConfig | null = null, credentials: Credentials | null = null;
    try {
      config = JSON.parse(readFileSync(options.configPath ?? join(directory, "firebase.json"), "utf8"));
      credentials = JSON.parse(readFileSync(options.credentialsPath ?? join(directory, "firebase-service-account.json"), "utf8"));
      if (!config || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.projectId) ||
          !/^\d+$/.test(config.senderId) || !config.applicationId?.startsWith(`1:${config.senderId}:android:`) ||
          !config.apiKey || credentials?.project_id !== config.projectId || !credentials.client_email)
        throw new Error("Invalid Firebase configuration");
      createPrivateKey(credentials.private_key);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || config)
        this.failure = "Android push configuration is incomplete or invalid";
      config = null; credentials = null;
    }
    this.config = config; this.credentials = credentials;
    try {
      const saved = JSON.parse(readFileSync(this.path, "utf8"));
      if (!Array.isArray(saved) || saved.length > 32 || saved.some(d => !validId(d.id) || !validToken(d.token)))
        throw new Error("Invalid Android device registry");
      this.devices = saved.filter(d => d.projectId === config?.projectId);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  state() { return { configured: !!this.config, devices: this.devices.filter(d => d.alerts !== false).length, error: this.failure }; }
  hasSubscribers() { return !!this.config && this.devices.some(d => d.alerts !== false); }

  hasLampSubscribers() { return !!this.config && this.devices.some(d => d.lamp === true); }

  private save(devices: Device[]) {
    writePrivateState(this.path, devices);
    this.devices = devices;
  }

  private async bearer(): Promise<string> {
    if (this.access && this.access.expires > Date.now() + 60_000) return this.access.token;
    if (this.authorizing) return this.authorizing;
    this.authorizing = (async () => {
      const now = Math.floor(Date.now() / 1000);
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const claims = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({
        iss: this.credentials!.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
      });
      const assertion = claims + "." + sign("RSA-SHA256", Buffer.from(claims), this.credentials!.private_key).toString("base64url");
      const response = await this.request("https://oauth2.googleapis.com/token", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      });
      const body = await response.json() as { access_token?: string; expires_in?: number };
      if (!response.ok || !body.access_token || !Number.isFinite(body.expires_in) || body.expires_in! <= 0)
        throw new Error("Android push authentication failed");
      this.access = { token: body.access_token, expires: Date.now() + body.expires_in! * 1000 };
      return this.access.token;
    })().finally(() => { this.authorizing = undefined; });
    return this.authorizing;
  }

  private async deliver(device: Device, message: PushPayload | LampRefresh, canDeliver: () => boolean): Promise<boolean> {
    const lamp = "kind" in message;
    const expires = Date.now() + (lamp ? 30 * 60_000 : 90_000);
    const event = randomUUID();
    const active = () => canDeliver() && this.devices.some(d => d.id === device.id && d.token === device.token && (lamp ? d.lamp === true : d.alerts !== false)) && Date.now() < expires;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!active()) return false;
      try {
        const bearer = await this.bearer();
        if (!active()) return false;
        const response = await this.request(`https://fcm.googleapis.com/v1/projects/${this.config!.projectId}/messages:send`, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({ message: {
            token: device.token,
            data: {
              ...(lamp ? { kind: "lamp-refresh" } : { title: message.title, body: message.body, tag: message.tag, url: message.url ?? "/agents" }),
              installation: device.id, expires: String(expires), event,
            },
            android: { priority: lamp ? "NORMAL" : "HIGH", ...(lamp && { collapse_key: "floor-lamp" }),
              ttl: `${Math.max(1, Math.floor((expires - Date.now()) / 1000))}s`, restricted_package_name: "com.themedo.st.widgets" },
          } }),
        });
        if (response.ok) { this.failure = null; return true; }
        const body = await response.json().catch(() => ({})) as { error?: { details?: { errorCode?: string }[] } };
        if (body.error?.details?.some(d => d.errorCode === "UNREGISTERED")) {
          this.save(this.devices.filter(d => d.id !== device.id || d.token !== device.token));
          this.failure = "A phone needs to reconnect notifications";
          return false;
        }
        this.failure = `Android push delivery failed (HTTP ${response.status})`;
        if (response.status === 401) this.access = undefined;
        else if (response.status !== 429 && response.status < 500) return false;
        const retryAfter = response.headers.get("retry-after");
        const delay = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : 1000 * 2 ** attempt;
        if (attempt < 2 && Number.isFinite(delay) && Date.now() + Math.max(1000, delay) < expires)
          await this.wait(Math.max(1000, delay));
        else return false;
      } catch {
        this.failure = "Android push could not reach Google";
        if (attempt < 2) await this.wait(1000 * 2 ** attempt);
      }
    }
    return false;
  }

  async broadcast(message: PushPayload, canDeliver: () => boolean) {
    await Promise.all(this.devices.filter(d => d.alerts !== false).map(device => this.deliver(device, message, canDeliver)));
  }

  async refreshLamps(canDeliver: () => boolean) {
    await Promise.all(this.devices.filter(d => d.lamp === true).map(device => this.deliver(device, {kind: "lamp-refresh"}, canDeliver)));
  }

  async handle(request: Request, path: string): Promise<Response> {
    if (path === "/config" && request.method === "GET") return json({ ...this.state(), config: this.config, lampUpdates: true });
    if (request.method !== "POST" || !["/subscribe", "/unsubscribe", "/test"].includes(path)) return json({error: "Unknown Android push operation"}, 404);
    const value = await smallBody(request);
    if (!validId(value?.id) || !validToken(value?.token)) return json({error: "Invalid phone registration"}, 400);
    if (path === "/unsubscribe") {
      this.save(this.devices.filter(d => d.id !== value.id || d.token !== value.token));
      return json({registered: false});
    }
    if (!this.config) return json({error: this.failure ?? "Android push is not configured on S.T."}, 503);
    if (value.projectId !== this.config.projectId) return json({error: "Reconnect this phone to the current Firebase project"}, 409);
    if (path === "/subscribe") {
      const others = this.devices.filter(d => d.id !== value.id && d.token !== value.token);
      if (others.length >= 32) return json({error: "Too many registered phones"}, 409);
      if ((value.alerts !== undefined && typeof value.alerts !== "boolean") ||
          (value.lamp !== undefined && typeof value.lamp !== "boolean") ||
          (value.alerts === false && value.lamp !== true))
        return json({error: "Invalid subscription settings"}, 400);
      this.save([...others, {id: value.id, token: value.token, projectId: this.config.projectId,
        ...(value.alerts === false && { alerts: false }), ...(value.lamp === true && { lamp: true })}]);
      return json({registered: true});
    }
    const device = this.devices.find(d => d.id === value.id && d.token === value.token);
    if (!device) return json({error: "Register this phone first"}, 404);
    const sent = await this.deliver(device, {pane_id: null, title: "S.T. Widgets", body: "Phone notifications are connected", tag: "st-push-test", url: "/agents"}, () => true);
    return json(sent ? {sent: true} : {error: this.failure ?? "Could not send test notification"}, sent ? 200 : 502);
  }
}
