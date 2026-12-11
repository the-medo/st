import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativePush } from "./native-push";
import { MobileMode } from "./mobile-mode";
import type { MedoChat } from "../../integrations/ovis/app/shared/medo";

const id = "fc51ad50-1111-4000-8000-111111111111";
const token = "fixture-token-".repeat(8);
const config = {projectId: "st-push-fixture", applicationId: "1:123456:android:abc", senderId: "123456", apiKey: "fixture-public-key"};
const message = {pane_id: null, title: "A chat", body: "Conversation finished", tag: "st-conversation-1", url: "/agents?saved=1"};
const request = (path: string, value?: unknown) => new Request("https://fixture/api/medo/mobile/native" + path,
  value === undefined ? {} : {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(value)});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "st-native-push-"));
  const dir = join(root, "st-mobile");
  mkdirSync(dir);
  const key = generateKeyPairSync("rsa", {modulusLength: 2048});
  writeFileSync(join(dir, "firebase.json"), JSON.stringify(config));
  writeFileSync(join(dir, "firebase-service-account.json"), JSON.stringify({project_id: config.projectId,
    client_email: "push@example.iam.gserviceaccount.com", private_key: key.privateKey.export({type: "pkcs8", format: "pem"})}));
  const sent: any[] = [], claims: any[] = [], delays: number[] = [];
  let respond = () => Response.json({name: "fixture-message"});
  const options = {wait: async (ms: number) => { delays.push(ms); }, fetch: (async (url: string, init: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const jwt = (init.body as URLSearchParams).get("assertion")!.split(".");
      expect(verify("RSA-SHA256", Buffer.from(jwt.slice(0, 2).join(".")), key.publicKey, Buffer.from(jwt[2]!, "base64url"))).toBe(true);
      claims.push(JSON.parse(Buffer.from(jwt[1]!, "base64url").toString()));
      return Response.json({access_token: "fixture-oauth", expires_in: 3600});
    }
    expect(url).toBe(`https://fcm.googleapis.com/v1/projects/${config.projectId}/messages:send`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-oauth");
    sent.push(JSON.parse(init.body as string).message);
    return respond();
  }) as typeof fetch};
  const service = new NativePush(dir, options);
  const value = {id, token, projectId: config.projectId};
  return {root, dir, options, service, value, sent, claims, delays,
    respond: (next: typeof respond) => { respond = next; },
    close: () => rmSync(root, {recursive: true, force: true}),
    enroll: () => service.handle(request("/subscribe", value), "/subscribe")};
}

test("native registration persists privately, rotates per installation and exposes no credentials", async () => {
  const f = fixture();
  try {
    const publicConfig = await (await f.service.handle(request("/config"), "/config")).json();
    expect(publicConfig).toEqual({configured: true, devices: 0, error: null, config, lampUpdates: true});
    expect((await f.enroll()).ok).toBe(true);
    expect(statSync(join(f.dir, "android-devices.json")).mode & 0o777).toBe(0o600);
    expect(new NativePush(f.dir, f.options).hasSubscribers()).toBe(true);
    const replacement = {...f.value, token: token + "-new"};
    await f.service.handle(request("/subscribe", replacement), "/subscribe");
    await f.service.handle(request("/unsubscribe", f.value), "/unsubscribe");
    expect(f.service.state().devices).toBe(1);
    await f.service.broadcast(message, () => true);
    expect(f.sent[0]).toMatchObject({token: replacement.token, data: {title: message.title, body: message.body, tag: message.tag, url: message.url, installation: id},
      android: {priority: "HIGH", restricted_package_name: "com.themedo.st.widgets"}});
    expect(f.sent[0].notification).toBeUndefined();
    expect(f.claims[0]).toMatchObject({scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token"});
    await f.service.broadcast(message, () => true);
    expect(f.claims).toHaveLength(1);
    await f.service.handle(request("/unsubscribe", replacement), "/unsubscribe");
    expect(f.service.hasSubscribers()).toBe(false);
  } finally { f.close(); }
});

test("retry retains its event identity, observes mobile mode, and retires only explicitly unregistered tokens", async () => {
  const f = fixture();
  try {
    await f.enroll();
    let attempts = 0;
    f.respond(() => ++attempts === 1 ? Response.json({}, {status: 503, headers: {"retry-after": "2"}}) : Response.json({}));
    await f.service.broadcast(message, () => true);
    expect(f.delays).toEqual([2000]);
    expect(f.sent[0].data.event).toBe(f.sent[1].data.event);
    f.respond(() => Response.json({}, {status: 403}));
    await f.service.broadcast(message, () => true);
    expect(f.service.hasSubscribers()).toBe(true);
    expect(f.service.state().error).toContain("403");
    const count = f.sent.length;
    await f.service.broadcast(message, () => false);
    expect(f.sent).toHaveLength(count);
    f.respond(() => Response.json({error: {details: [{errorCode: "UNREGISTERED"}]}}, {status: 404}));
    await f.service.broadcast(message, () => true);
    expect(f.service.hasSubscribers()).toBe(false);
    expect(JSON.parse(readFileSync(join(f.dir, "android-devices.json"), "utf8"))).toEqual([]);
  } finally { f.close(); }
});

test("rejects malformed, oversized and mismatched registrations and tests only the registered phone", async () => {
  const f = fixture();
  try {
    for (const value of [{}, {...f.value, token: "x"}, {...f.value, ignored: "x".repeat(9000)},
      {...f.value, alerts: false}, {...f.value, alerts: false, lamp: false}, {...f.value, lamp: "true"}])
      expect((await f.service.handle(request("/subscribe", value), "/subscribe")).status).toBe(400);
    expect((await f.service.handle(request("/subscribe", {...f.value, projectId: "different"}), "/subscribe")).status).toBe(409);
    expect((await f.service.handle(request("/test", f.value), "/test")).status).toBe(404);
    await f.enroll();
    expect((await f.service.handle(request("/test", f.value), "/test")).ok).toBe(true);
    expect(f.sent[0].data.body).toBe("Phone notifications are connected");
  } finally { f.close(); }
});

test("turning mobile mode off cancels an in-flight retry", async () => {
  const f = fixture();
  try {
    await f.enroll();
    let enabled = true;
    const service = new NativePush(f.dir, {...f.options, wait: async () => { enabled = false; }});
    f.respond(() => Response.json({}, {status: 503}));
    await service.broadcast(message, () => enabled);
    expect(f.sent).toHaveLength(1);
  } finally { f.close(); }
});

test("a token replaced during OAuth authorization never receives the queued alert", async () => {
  const f = fixture();
  try {
    await f.enroll();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const service = new NativePush(f.dir, {...f.options, fetch: (async (...args: Parameters<typeof fetch>) => {
      await held;
      return f.options.fetch(...args);
    }) as typeof fetch});
    const sending = service.broadcast(message, () => true);
    await service.handle(request("/subscribe", {...f.value, token: token + "-replacement"}), "/subscribe");
    release(); await sending;
    expect(f.sent).toHaveLength(0);
  } finally { f.close(); }
});

test("a native-only phone receives new completions and input requests with mode gating and no old inbox replay", async () => {
  const f = fixture();
  const chat: MedoChat = {id: "chat-1", title: "Fixture chat", paneId: "room:1", project: "work", cwd: "/fixture",
    updated: 1, archived: false, done: false, unavailable: null, folder: null,
    activity: {revision: 1, completionId: "previous", unread: true, status: "done"}};
  const mode = new MobileMode(f.root, async () => [chat], true, f.options);
  const setMode = (enabled: boolean, revision: number) => mode.handle(request("", {enabled, revision}), "");
  try {
    await mode.handle(request("/subscribe", f.value), "/native/subscribe");
    expect(mode.state().phoneRegistered).toBe(true);
    await setMode(true, 0); await mode.sample();
    expect(f.sent).toHaveLength(0);
    chat.activity = {revision: 2, completionId: "fresh", unread: true, status: "done"};
    await mode.sample(); await mode.sample();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].data).toMatchObject({body: "Conversation finished", url: "/agents?saved=chat-1&open=1"});
    chat.activity.status = "blocked";
    await mode.sample();
    expect(f.sent[1].data.url).toBe("/agents?saved=chat-1&open=1");
    await setMode(false, 1);
    chat.activity.completionId = "off-completion";
    await mode.sample();
    await setMode(true, 2); await mode.sample();
    expect(f.sent).toHaveLength(2);
    mode.stop();
    chat.activity.completionId = "after-stop";
    await mode.sample();
    expect(f.sent).toHaveLength(2);
  } finally { mode.stop(); f.close(); }
});

test("lamp-only installs get collapsible silent hints independently of agent alerts", async () => {
  const f = fixture();
  try {
    await f.service.handle(request("/subscribe", {...f.value, alerts: false, lamp: true}), "/subscribe");
    const reload = new NativePush(f.dir, f.options);
    expect(reload.hasLampSubscribers()).toBe(true);
    expect(reload.hasSubscribers()).toBe(false);
    await reload.broadcast(message, () => true);
    expect(f.sent).toHaveLength(0);
    await reload.refreshLamps(() => true);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].android).toMatchObject({priority: "NORMAL", collapse_key: "floor-lamp"});
    expect(f.sent[0].notification).toBeUndefined();
    expect(Object.keys(f.sent[0].data).sort()).toEqual(["event", "expires", "installation", "kind"]);
    expect(f.sent[0].data).toMatchObject({kind: "lamp-refresh", installation: id});
    await reload.handle(request("/subscribe", f.value), "/subscribe"); // existing 1.0.9 app
    await reload.refreshLamps(() => true);
    expect(f.sent).toHaveLength(1);
    expect(reload.hasSubscribers()).toBe(true);
    expect(reload.hasLampSubscribers()).toBe(false);
  } finally { f.close(); }
});
