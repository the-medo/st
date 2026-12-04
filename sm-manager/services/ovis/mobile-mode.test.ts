import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MobileMode } from "./mobile-mode";
import { startFakePushService } from "../../integrations/ovis/app/server/push.fake";
import type { MedoChat } from "../../integrations/ovis/app/shared/medo";
import { handleMedoRequest } from "../../integrations/ovis/app/server/medo";

const req = (path: string, value?: unknown) => new Request("http://localhost/api/medo/mobile" + path,
  value === undefined ? {} : {method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(value)});

test("mobile mode gates encrypted phone delivery, survives restart and refuses stale toggles", async () => {
  const dir = mkdtempSync(join(tmpdir(), "st-mobile-"));
  const phone = await startFakePushService();
  const chat: MedoChat = {id:"chat-1", title:"Invoice", paneId:"room:1", project:"work", cwd:"/fixture",
    updated:1, archived:false, done:false, unavailable:null, folder:null,
    activity:{revision:1, completionId:"previous", unread:true, status:"done"}};
  let reads = 0;
  let hold: Promise<void> | undefined;
  const mode = new MobileMode(dir, async () => { reads++; await hold; return [chat]; }, true);
  const post = (value: unknown) => mode.handle(req("", value), "");
  try {
    expect(mode.state()).toMatchObject({enabled:false, revision:0});
    const enrolled = await mode.handle(req("/push/subscribe", {subscription:phone.subscription}), "/push/subscribe");
    expect(enrolled.status).toBe(204);
    await mode.sample();
    expect(reads).toBe(0);
    expect((await post({enabled:true, revision:0})).ok).toBe(true);
    await mode.sample();
    expect(phone.received).toHaveLength(0);
    chat.activity!.status = "blocked";
    await mode.sample();
    expect(phone.received[0]).toMatchObject({vapidValid:true, ttl:90, urgency:"high",
      payload:{title:"Invoice",body:"Needs your input",url:"/agents?saved=chat-1&open=1"}});
    await mode.sample();
    expect(phone.received).toHaveLength(1);
    chat.activity = {revision:3, completionId:"finished", status:"done", unread:true};
    await mode.sample();
    expect(phone.received[1]!.payload.url).toBe("/agents?saved=chat-1&open=1");
    chat.title = "Renamed";
    await mode.sample();
    expect(phone.received).toHaveLength(2);
    expect((await post({enabled:false, revision:0})).status).toBe(409);
    expect(new MobileMode(dir, async () => [], true).state()).toMatchObject({enabled:true, revision:1, phoneRegistered:true});

    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    const inFlight = mode.sample();
    expect((await post({enabled:false, revision:1})).ok).toBe(true);
    chat.activity!.status = "blocked";
    release(); await inFlight; hold = undefined;
    const before = reads;
    await mode.sample();
    expect(reads).toBe(before);
    expect(phone.received).toHaveLength(2);
    expect((await post({enabled:true, revision:2})).ok).toBe(true);
    await mode.sample();
    expect(phone.received).toHaveLength(2);

    const earlier = performance.now();
    chat.activity = {revision:4, completionId:"finished", status:"working", unread:false};
    await mode.sample();
    chat.activity.status = "blocked";
    await mode.observeCatalog([chat], earlier);
    expect(phone.received).toHaveLength(2);
    await mode.observeCatalog([chat], performance.now());
    await mode.sample();
    expect(phone.received).toHaveLength(3);
  } finally { mode.stop(); phone.stop(); rmSync(dir, {recursive:true, force:true}); }
});

test("a watch-only Agents session cannot set mobile mode or enroll a phone", async () => {
  const old = process.env.MEDO_PROJECTS;
  process.env.MEDO_PROJECTS = "1";
  try {
    for (const path of ["", "/push/subscribe", "/native/config", "/native/subscribe", "/native/test"]) {
      const request = req(path, {});
      expect((await handleMedoRequest(request, new URL(request.url), true))?.status).toBe(403);
    }
  } finally {
    if (old === undefined) delete process.env.MEDO_PROJECTS;
    else process.env.MEDO_PROJECTS = old;
  }
});
