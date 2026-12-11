import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { MedoChat, MobileModeState } from "../../integrations/ovis/app/shared/medo";
import { createPushService, handlePushRequest } from "../../integrations/ovis/app/server/push";
import { writePrivateState } from "../../integrations/ovis/app/server/private-state";
import { watchLamp } from "./lamp-events";
import { NativePush, type NativePushOptions } from "./native-push";

const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

const pollInterval = 10_000;

type Activity = { status: string; completion: string | null };

function load(path: string): MobileModeState {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (typeof value?.enabled !== "boolean" || !Number.isSafeInteger(value.revision) || value.revision < 0)
      throw new Error("Invalid saved mobile mode");
    return { enabled: value.enabled, revision: value.revision };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { enabled: false, revision: 0 };
    throw error;
  }
}

/** Only explicitly enrolled S.T. phones receive these alerts, independently of desktop presence. */
export class MobileMode {
  private readonly path: string;
  private current: MobileModeState;
  private readonly push;
  private readonly native;
  private previous: Map<string, Activity> | null = null;
  private lastRead = -Infinity;
  private inFlight: Promise<void> | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;
  private lamp?: AbortController;

  constructor(stateDir: string, private readonly chats: () => Promise<MedoChat[]>, loopbackHttp = false, nativeOptions: NativePushOptions = {}) {
    const directory = join(stateDir, "st-mobile");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.path = join(directory, "mode.json");
    this.current = load(this.path);
    this.native = new NativePush(directory, nativeOptions);
    this.push = createPushService({ stateDir: directory, loopbackHttp, ttlSeconds: 90,
      canDeliver: () => !this.stopped && this.current.enabled });
  }

  state() { return { ...this.current, phoneRegistered: this.push.hasSubscribers() || this.native.hasSubscribers(), androidPush: this.native.state() }; }

  start() {
    this.timer = setInterval(() => { this.wake(); this.syncLampWatch(); }, pollInterval);
    this.timer.unref();
    this.syncLampWatch();
    this.wake();
  }

  stop() { this.stopped = true; clearInterval(this.timer); this.lamp?.abort(); }

  private syncLampWatch() {
    if (!this.timer || this.stopped || !this.native.hasLampSubscribers()) { this.lamp?.abort(); return; }
    if (this.lamp) return;
    const controller = this.lamp = new AbortController();
    void watchLamp(controller.signal, () => {
      void this.native.refreshLamps(() => !controller.signal.aborted).catch(() => console.warn("Could not send lamp refresh."));
    }).catch(() => { /* An unconfigured or offline Home Assistant is retried on the next tick. */ })
      .finally(() => { this.lamp = undefined; });
  }

  private wake() {
    if (this.previous && performance.now() - this.lastRead < pollInterval) return;
    void this.sample().catch(() => console.warn("Mobile alerts could not read the conversation catalogue."));
  }

  async sample(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.stopped || !this.current.enabled || (!this.push.hasSubscribers() && !this.native.hasSubscribers())) return;
    const revision = this.current.revision;
    this.inFlight = this.collect(revision).finally(() => {
      this.inFlight = null;
      if (revision !== this.current.revision && this.current.enabled) this.wake();
    });
    return this.inFlight;
  }

  private async collect(revision: number) {
    const started = performance.now();
    const chats = await this.chats();
    if (this.stopped || this.current.revision !== revision || started <= this.lastRead) return;
    await this.compare(chats, started);
  }

  // An open sidebar already reads these data. Its fresh snapshot also advances the alerts.
  observeCatalog(chats: MedoChat[], started: number) {
    if (!this.previous || this.stopped || started <= this.lastRead) return;
    return this.compare(chats, started).catch(() => console.warn("Could not send mobile alerts."));
  }

  private async compare(chats: MedoChat[], started: number) {
    const revision = this.current.revision;
    this.lastRead = started;
    const next = new Map<string, Activity>();
    const sends: Promise<void>[] = [];
    for (const chat of chats) {
      const status = chat.activity?.status || chat.status || "idle";
      const completion = chat.activity?.completionId ?? null;
      const old = this.previous?.get(chat.id);
      next.set(chat.id, { status, completion });
      if (chat.archived || chat.done || chat.unavailable) continue;
      if (!this.previous) continue; // enabling takes a baseline without announcing an old inbox
      const input = status === "blocked" && old?.status !== "blocked";
      const finished = chat.activity
        ? chat.activity.unread && !!completion && completion !== old?.completion
        : status === "done" && old?.status !== "done";
      if (!input && !finished) continue;
      // Resolve the stable conversation ID when tapped; a terminal can end or
      // switch conversations between notification delivery and opening it.
      const params = new URLSearchParams({ saved: chat.id, open: "1" });
      const message = {
        pane_id: input ? chat.paneId ?? null : null, title: chat.title.slice(0, 160) || "S.T. Agents",
        body: input ? "Needs your input" : "Conversation finished",
        tag: "st-conversation-" + chat.id, url: "/agents?" + params.toString(),
      };
      sends.push(this.push.broadcast(message, input ? "high" : "normal"));
      sends.push(this.native.broadcast(message, () => !this.stopped && this.current.enabled && this.current.revision === revision));
    }
    this.previous = next;
    await Promise.all(sends);
  }

  async handle(request: Request, path: string): Promise<Response> {
    if (path === "" && request.method === "GET") return json(this.state());
    if (path === "" && request.method === "POST") {
      if (!request.headers.get("content-type")?.startsWith("application/json")) return json({error:"Expected JSON"}, 415);
      const value = await request.json().catch(() => null);
      if (typeof value?.enabled !== "boolean" || !Number.isSafeInteger(value.revision)) return json({error:"Invalid mobile mode"}, 400);
      if (value.revision !== this.current.revision) return json(this.state(), 409);
      if (value.enabled !== this.current.enabled) {
        const next = {enabled: value.enabled, revision: this.current.revision + 1};
        writePrivateState(this.path, next);
        this.current = next;
        this.previous = null;
        this.wake();
      }
      return json(this.state());
    }
    const route = request.method + " " + path;
    if (path.startsWith("/native/")) {
      const response = await this.native.handle(request, path.slice("/native".length));
      if (response.ok && request.method === "POST") {
        this.syncLampWatch();
        if (route === "POST /native/subscribe") this.wake();
      }
      return response;
    }
    if (["GET /push", "POST /push/subscribe", "POST /push/status", "DELETE /push/subscribe"].includes(route)) {
      const response = await handlePushRequest(request, "/api" + path, this.push, null);
      if (route === "POST /push/subscribe" && response?.ok) this.wake();
      if (response) return response;
    }
    return json({error:"Unknown mobile mode operation"}, 404);
  }
}
