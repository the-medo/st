/** S.T. owns deployment. This entry has no upstream updater or runtime installer. */
import { join } from "node:path";
import { VoiceService } from "../../integrations/ovis/app/server/voice";

process.env["ST_OVIS_BASE_PATH"] = "/agents";
const { createServer } = await import(
  "../../integrations/ovis/app/server/index"
);
const { startRuntime } = await import(
  "../../integrations/ovis/app/server/herdr-core/runtime"
);
const stateDir = process.env["OVIS_STATE_DIR"];
const port = Number(process.env["PORT"]);
if (!stateDir || !Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Supply a private OVIS_STATE_DIR and unprivileged PORT");
const adapter = await startRuntime(stateDir);
const runtimeDir = process.env["XDG_RUNTIME_DIR"];
const { MobileMode } = await import("./mobile-mode");
const { medoCall } = await import("../../integrations/ovis/app/server/medo");
let mobile: InstanceType<typeof MobileMode> | undefined;
try {
  mobile = new MobileMode(stateDir, async () => (await medoCall({ operation: "index" })).chats);
  mobile.start();
} catch (error) {
  console.error("Could not start mobile notifications", error);
}
// Ends idle terminals of conversations marked done. ST_OVIS_CLOSE_DONE=0 turns it off.
const { DoneCloser } = await import("./done-closer");
const closer = process.env["MEDO_PROJECTS"] === "1" && process.env["ST_OVIS_CLOSE_DONE"] !== "0"
  ? new DoneCloser(() => medoCall({ operation: "close-done" }, 5 * 60_000))
  : undefined;
closer?.start();
const instance = createServer({
  ...(mobile && { stMobile: mobile }),
  voice: new VoiceService({
    stateDir, env: process.env, fetch,
    ...(runtimeDir ? { localSocket: join(runtimeDir, "st-agents-dictation.sock") } : {}),
  }),
  stateDir,
  port,
  hostname: "127.0.0.1",
  tailscaleServeOnly: true,
  registerBridge: false,
});
let closing = false;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    mobile?.stop();
    closer?.stop();
    instance.stop();
    adapter?.stop();
    process.exit(0);
  });
console.log(`S.T. Agents bridge listening on loopback:${instance.port}`);
