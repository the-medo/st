import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import type { Panel, TaskProject } from "../src/calendar";
import { defaultHouse, type ObjectMemory, type PropertyJob } from "../src/propertyProtocol";
import { propertyCSP } from "../scripts/validate-property.mjs";
import { testProperty } from "./property-fixture";

const property = await testProperty();
const replayId = "e37da215-2f4d-4756-bce1-55804c9253d2";
const history = {stageAt:100240, revision:"fixture-two",baseRevision:"fixture-one",
  objectFrames:[{at:100000,objects:{window:{state:"closed"}}},{at:100180,objects:{window:{state:"open"}}}],
  job:{id:replayId,phase:"building",
  startedAt:100000,buildAt:100180,clearAt:100390,target:"toolroom",newRoom:true,newRooms:["toolroom"]}};
const clockShim = await Bun.file(new URL("../scripts/replay-clock.js",import.meta.url)).text();
const world: {revision: string; job: PropertyJob | null; objects:ObjectMemory} = {
  revision: "fixture-one", job: null, objects:{window:{state:"ajar"}},
};

// Exercise the production bundle and its service worker without using household data.
const panel: Panel = {
  room_reply: "A long room update that must fit beside the navigation on the physical faceplate. ".repeat(5),
  view: "home",
  house: { ...defaultHouse },
  theme: "bluehour",
  revision: 1,
  views: ["home", "clock", "gallery", "robot", "picture", "custom"],
  spec: { kind: "dashboard", widgets: ["calendar", "tasks"] },
  planner_status: "ok",
  task_projects: [],
  records: [
    { id: 7, kind: "event", title: "Test event", starts: "2026-12-08", done: false },
    { id: "task-1", kind: "task", title: "Test task", done: false, version: "v1" },
  ],
};
const task = panel.records[1];
let events: ReadableStreamDefaultController<string> | undefined;
let power: ReadableStreamDefaultController<string> | undefined;
let night = false;
let worldReads = 0;
let household: unknown = null;
const projectKeys: string[] = [];
let galleryPhotos: string[] = [];
const previousPhotos: (string | null)[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/droid-world/replays/"+replayId+".json") return Response.json(history);
    if (/^\/droid-world\/replay-release\/fixture-(one|two)\/index\.html$/.test(path)) {
      return new Response(property.html.replace("</head>",()=>"<script>"+clockShim+"</script></head>"),
        {headers: {"Content-Type":"text/html","Content-Security-Policy":propertyCSP}});
    }
    if (path === "/api/household") return Response.json(household);
    if (path === "/droid-world/state.json") {
      worldReads++;
      return Response.json(world, {headers: {"Cache-Control": "no-store"}});
    }
    if (/^\/droid-world\/releases\/fixture-(one|two)\/index\.html$/.test(path)) {
      return new Response(property.html, {headers: {"Content-Type": "text/html", "Content-Security-Policy": propertyCSP, "Cache-Control":"private, max-age=31536000, immutable"}});
    }
    if (path === "/api/faceplate-power") {
      return new Response(new ReadableStream<string>({
        start(controller) {
          power = controller;
          controller.enqueue("data: " + night + "\n\n");
        },
      }), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/events") {
      const stream = new ReadableStream<string>({
        start(controller) {
          events = controller;
          controller.enqueue(": connected\n\n");
        },
        cancel() {
          events = undefined;
        },
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/display") {
      if (req.method === "POST") {
        const { name, theme, house } = await req.json();
        if (house) panel.house = { ...defaultHouse, ...panel.house, ...house };
        if (theme) panel.theme = theme;
        if (name) {
          panel.view = name;
          const specs: Record<string, Panel["spec"]> = {
            home: { kind: "dashboard", widgets: ["calendar", "tasks"] },
            clock: { kind: "scene" },
            gallery: { kind: "gallery" },
            robot: { kind: "scene", model: "robot" },
            picture: { kind: "photo", asset: "picture" },
            custom: { kind: "app", asset: "custom" },
          };
          panel.spec = specs[name];
        }
        panel.revision++;
      }
      return Response.json(panel);
    }
    if (path === "/api/planner") {
      const { action, args, idempotency_key } = await req.json();
      if (action === "parse_task")
        return Response.json({
          schedule: { title: "Read", start: 5, end: 13, due: "2026-12-08", recurrence: null },
        });
      projectKeys.push(idempotency_key);
      if (projectKeys.length === 1) return new Response("Lost response", { status: 503 });
      const project: TaskProject = { id: "project-1", version: "v1", ...args };
      panel.task_projects = [project];
      return Response.json(project);
    }
    if (path === "/api/records/task-1") {
      const patch = await req.json();
      if (patch.version !== task.version) return new Response(null, { status: 409 });
      Object.assign(task, patch, { version: "v3" });
      panel.revision++;
      return Response.json(panel);
    }
    if (path === "/api/asset/gallery/next") {
      const previous = new URL(req.url).searchParams.get("previous");
      previousPhotos.push(previous);
      if (!galleryPhotos.length) return Response.json(null);
      const index = previous === "0" && galleryPhotos.length > 1 ? 1 : 0;
      return Response.json({ id: String(index), data: previous === String(index) ? undefined : galleryPhotos[index] });
    }
    if (path === "/api/asset/photo/picture") {
      return new Response(Bun.file(new URL("../src/landscapes/dune.webp", import.meta.url)));
    }
    if (path === "/api/asset/app/custom") {
      return new Response("<p>Test embedded app</p>", { headers: { "Content-Type": "text/html" } });
    }
    const asset = Bun.file(new URL("../dist" + (path === "/" ? "/index.html" : path), import.meta.url));
    return (await asset.exists()) ? new Response(asset) : new Response(null, { status: 404 });
  },
});

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const context = await browser.newContext({
    viewport: { width: 800, height: 480 },
    hasTouch: true,
    timezoneId: "UTC",
  });
  await context.addInitScript(() => {
    // Observe the actual sandbox message, including on an offline reload of the embedded release.
    if (parent !== window) addEventListener("message", e => {
      if (e.source === parent && e.data?.type === "context") {
        if (document.documentElement) document.documentElement.dataset.savedWindow = e.data.objects?.window?.state ?? "unset";
      }
    });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  await page.goto(server.url.href, { waitUntil: "domcontentloaded" });
  await page.getByText("Connected", { exact: true }).waitFor();
  await page.getByText("Test event").waitFor();
  events!.enqueue("event: attention\ndata: " + (Date.now() + 8000) + "\n\n");
  await page.locator("iframe.property-frame").waitFor();
  events!.enqueue("event: attention\ndata: 0\n\n");
  await page.getByText("Test event").waitFor();

  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= 800 && document.documentElement.scrollHeight <= 480,
    ),
  );
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.getByRole("button", { name: "Themes, current theme: Blue Hour" }).tap();
  await page.getByRole("button", { name: "Canopy", exact: true }).tap();
  await page.locator('main[data-theme="canopy"]').waitFor();

  await page.getByRole("button", { name: "Edit task: Test task" }).tap();
  task.version = "v2";
  task.title = "Updated elsewhere";
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await page.getByRole("button", { name: "Load latest" }).tap();
  assert.equal(await page.getByRole("textbox").inputValue(), "Updated elsewhere");
  await page.getByRole("textbox").fill("Read tomorrow");
  await page.getByText("Scheduled · 2026-12-08").waitFor();
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  await page.getByRole("checkbox", { name: "Complete Read" }).tap();
  await page.getByRole("checkbox", { name: "Reopen Read", checked: true }).waitFor();
  assert.equal(task.title, "Read");

  await page.getByRole("button", { name: "Projects", exact: true }).tap();
  await page.getByRole("button", { name: "New project" }).tap();
  await page.getByLabel("Project name").fill("Panel project");
  await page.getByRole("button", { name: "Save project" }).tap();
  await page.getByRole("alert").waitFor();
  await page.getByRole("button", { name: "Save project" }).tap();
  await page.getByRole("switch", { name: "Show Panel project on screen" }).waitFor();
  assert.ok(projectKeys[0]);
  assert.deepEqual(projectKeys, [projectKeys[0], projectKeys[0]]);
  await page.keyboard.press("Escape");

  for (const [view, selector] of [
    ["3D clock", ".scene canvas"],
    ["picture", ".stage img"],
    ["custom", 'iframe[sandbox="allow-scripts"]'],
  ]) {
    if (view === "3D clock") {
      await page.clock.install({ time: new Date("2026-12-03T23:59:00Z") });
      await page.clock.pauseAt(new Date("2026-12-03T23:59:30Z"));
    }
    await page.getByRole("button", { name: "Views", exact: true }).tap();
    await page.getByRole("button", { name: view, exact: true }).tap();
    await page.locator(selector).waitFor();
    if (view === "3D clock") {
      const reading = page.locator(".clock-reading");
      await reading.waitFor({ state: "attached" });
      assert.equal(await reading.textContent(), "23:59");
      assert.deepEqual(await page.locator(selector).boundingBox(), { x: 0, y: 0, width: 800, height: 480 });
      const home = page.getByRole("button", { name: "Home", exact: true });
      assert.equal(await home.isVisible(), false);
      const before = await page.locator(selector).screenshot();
      await page.clock.fastForward(29000);
      assert.deepEqual(await page.locator(selector).screenshot(), before);
      await page.clock.fastForward(1000);
      assert.equal(await reading.textContent(), "00:00");
      assert.equal(await reading.getAttribute("datetime"), "00:00");
      assert.notDeepEqual(await page.locator(selector).screenshot(), before);
      await page.clock.resume();
      const controls = page.getByRole("button", { name: "Faceplate controls" });
      await controls.tap();
      await home.waitFor();
      await page.keyboard.press("Escape");
      await home.waitFor({ state: "hidden" });
      await controls.tap();
      await page.getByRole("button", { name: "Views", exact: true }).tap();
      await page.getByRole("button", { name: "Robot", exact: true }).tap();
      const host = page.locator("iframe.property-frame");
      const robot = page.frameLocator("iframe.property-frame");
      await host.waitFor();
      assert.equal(await host.getAttribute("sandbox"), "allow-scripts");
      await robot.locator(".scene-description").waitFor({ state: "attached" });
      await robot.locator('html[data-saved-window="ajar"]').waitFor({state:"attached"});
      assert.deepEqual(await robot.locator("canvas").boundingBox(), { x: 0, y: 0, width: 800, height: 480 });
      assert.equal(await page.locator(".clock-reading").count(), 0);
      assert.equal(await home.isVisible(), false);
      const sampledAt = Math.floor(await page.evaluate(() => Date.now()/1000));
      household = {sampledAt, signals: {washer: "busy", printer: "done"},
        notices: [{kind: "printer", at: sampledAt}],
        trip:{kind: "washer", start: sampledAt-60, end: sampledAt+65}};
      await robot.locator('.scene[data-resident-room="kitchen"][data-activity="using"]').waitFor({timeout:12000});
      await page.getByRole("button", {name:"Dismiss household alert"}).tap();
      await robot.getByRole("button", {name:"Around the house"}).tap();
      const around = page.getByRole("dialog",{name:"Around the house"});
      await around.getByText("Your print is ready").waitFor();
      const mirror = around.getByRole("switch", {name:"Mirror activity"});
      await mirror.tap();
      assert.equal(await mirror.getAttribute("aria-checked"), "false");
      await robot.getByText("Household", {exact:true}).waitFor();
      await mirror.tap();
      await around.getByRole("button", {name:"Close household"}).tap();
      await robot.getByText("Live", {exact:true}).waitFor();
      assert.equal(await page.locator(".house-notice").count(),0);
      household = null;
      const houseMap = robot.getByRole("button", { name: "Open house map" });
      await houseMap.tap();
      const plan = robot.getByRole("dialog", { name: "House map" });
      assert.equal(await plan.getByRole("button", {name: /^Watch /}).count(), property.roomCount);
      await plan.getByRole("button", {name:"Night", exact:true}).tap();
      await plan.getByRole("button", {name:"Watch Greenhouse"}).tap();
      await robot.locator('.scene[data-room="greenhouse"][data-lighting="night"]').waitFor();
      assert.deepEqual(panel.house, {camera:"greenhouse", lighting:"night"});
      night = true;
      assert.ok(power);
      power.enqueue("data: true\n\n");
      await page.getByRole("main", {name:"Faceplate standby"}).waitFor();
      assert.equal(await host.count(), 0);
      await context.setOffline(true);
      await page.reload({waitUntil:"domcontentloaded"});
      await page.getByRole("main", {name:"Faceplate standby"}).waitFor();
      const readsAsleep = worldReads;
      await page.clock.fastForward(10_000);
      assert.equal(await host.count(), 0);
      await context.setOffline(false);
      await page.reload({waitUntil:"domcontentloaded"});
      await page.getByRole("main", {name:"Faceplate standby"}).waitFor();
      await page.clock.fastForward(10_000);
      assert.equal(worldReads, readsAsleep);
      night = false;
      power.enqueue("data: false\n\n");
      await robot.locator('.scene[data-room="greenhouse"][data-lighting="night"] .scene-description').waitFor({state:"attached"});
      const dark = await robot.locator("canvas").screenshot();
      await houseMap.tap();
      await plan.getByRole("button", {name:"Day", exact:true}).tap();
      await plan.getByRole("button", {name:"Close house map"}).tap();
      await robot.locator('.scene[data-lighting="day"]').waitFor();
      assert.notDeepEqual(await robot.locator("canvas").screenshot(), dark);
      // The independent floor-plan link must not steer the shared faceplate.
      const preview = await context.newPage();
      await preview.goto(server.url.href + "?house=map&draft=fixture-two", {waitUntil:"domcontentloaded"});
      const draft = preview.frameLocator("iframe.property-frame");
      await draft.getByRole("button", {name:"Watch Toolroom"}).tap();
      assert.equal(await draft.locator(".household-launch").count(),0);
      await draft.locator('.scene[data-room="toolroom"] .scene-description').waitFor({state:"attached"});
      await draft.locator('html[data-saved-window="unset"]').waitFor({state:"attached"});
      assert.equal(await preview.locator("iframe").getAttribute("src"), "/droid-world/releases/fixture-two/index.html#map");
      assert.deepEqual(panel.house, {camera:"greenhouse", lighting:"day"});
      await preview.goto(server.url.href + "?house=map&replay="+replayId);
      await preview.getByRole("button",{name:"Pause replay"}).click();
      await draft.locator(".scene-description").waitFor({state:"attached"});
      await draft.locator('html[data-saved-window="closed"]').waitFor({state:"attached"});
      assert.match(await preview.locator("iframe").getAttribute("src") ?? "", /replay-release\/fixture-one/);
      const slider = preview.getByRole("slider",{name:"Replay position"});
      const paused = await slider.inputValue();
      await preview.getByRole("button",{name:"Jump to building"}).click();
      await preview.locator('iframe[src*="/replay-release/fixture-two/"]').waitFor();
      assert.equal(Number(await slider.inputValue()),240);
      await slider.fill("244");
      await draft.locator('.scene[data-resident-room="toolroom"][data-activity="building"]').waitFor();
      await draft.locator('html[data-saved-window="open"]').waitFor({state:"attached"});
      await preview.getByRole("button",{name:"Restart replay"}).click();
      await preview.locator('iframe[src*="/replay-release/fixture-one/"]').waitFor();
      assert.ok(Number(await slider.inputValue()) < Number(paused)+2);
      assert.deepEqual(panel.house, {camera:"greenhouse", lighting:"day"});
      await preview.close();
      // Events from other WindowProxy instances cannot modify the shared panel.
      await page.evaluate(() => window.postMessage({
        protocol: "st.faceplate.property.v1", type: "camera", value: "toolroom",
      }, location.origin));
      world.revision = "fixture-two";
      const now = await page.evaluate(() => Date.now()/1000);
      world.job = {id:"test-job", phase:"building", startedAt:now - 3600, buildAt:now + 90,
        baseRevision:"fixture-one", target:"toolroom", newRoom:true, newRooms:["toolroom"]};
      await robot.locator('.scene[data-activity="working"] .scene-description').waitFor({state:"attached"});
      assert.equal(await host.getAttribute("src"), "/droid-world/releases/fixture-one/index.html");
      world.job = {id:"test-job", phase:"designing", startedAt:now - 3600};
      await page.locator('iframe[src="/droid-world/releases/fixture-two/index.html"]').waitFor();
      await robot.locator('.scene[data-resident-room="workroom"][data-activity="working"] .scene-description').waitFor({state:"attached"});
      assert.deepEqual(panel.house, {camera:"greenhouse", lighting:"day"});
      world.job = null;
      assert.ok(events);
      panel.house = {camera:"workroom", lighting:"auto"};
      panel.revision++;
      events.enqueue("data: " + JSON.stringify(panel) + "\n\n");
      await robot.locator('.scene[data-room="workroom"]').waitFor();
      await houseMap.tap();
      await plan.getByRole("button", {name:"Follow S.T."}).tap();
      await page.waitForFunction(() => JSON.parse(localStorage.getItem("stapp-panel")!).house.camera === "follow");
      await context.setOffline(true);
      await page.reload({waitUntil:"domcontentloaded"});
      await robot.locator(".scene-description").waitFor({state:"attached"});
      await robot.locator('html[data-saved-window="ajar"]').waitFor({state:"attached"});
      assert.equal(await host.getAttribute("src"), "/droid-world/releases/fixture-two/index.html");
      await context.setOffline(false);
      await page.reload({waitUntil:"domcontentloaded"});
      await robot.locator(".scene-description").waitFor({state:"attached"});
      await robot.locator("canvas").tap();
    }
    if (view === "picture")
      await page.waitForFunction(
        () => (document.querySelector(".stage img") as HTMLImageElement)?.naturalWidth > 0,
      );
    if (view === "custom") await page.frameLocator(selector).getByText("Test embedded app").waitFor();
    await page.getByRole("button", { name: "Home", exact: true }).tap();
    await page.getByText("Test event").waitFor();
  }
  galleryPhotos = await page.evaluate(() => ["#ce8344", "#428566"].map(color => {
    const canvas = document.createElement("canvas");
    canvas.width = 3;
    canvas.height = 4;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 3, 4);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }));
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
  await page.getByRole("button", { name: "Views", exact: true }).tap();
  await page.getByRole("button", { name: "Gallery", exact: true }).tap();
  const photo = page.locator(".gallery img");
  await photo.waitFor();
  assert.deepEqual(await photo.boundingBox(), { x: 0, y: 0, width: 800, height: 480 });
  assert.equal(await photo.evaluate(el => getComputedStyle(el).objectFit), "contain");
  await page.clock.fastForward(29_999);
  assert.deepEqual(previousPhotos, [null]);
  await page.clock.fastForward(1);
  await page.locator(`.gallery img[src$="${galleryPhotos[1]}"]`).waitFor();
  assert.equal(await photo.count(), 1);
  assert.deepEqual(previousPhotos, [null, "0"]);
  galleryPhotos = [];
  await page.clock.fastForward(30_000);
  await page.getByText("Add photos to the Faceplate album in Immich.").waitFor();
  await page.getByRole("button", { name: "Faceplate controls" }).tap();
  await page.getByRole("button", { name: "Home", exact: true }).tap();
  await page.getByText("Test event").waitFor();
  await page.clock.fastForward(30_000);
  assert.deepEqual(previousPhotos, [null, "0", "1"]);
  await page.clock.resume();
  assert.ok(events);
  panel.room_reply = "Message from room";
  events.enqueue("data: " + JSON.stringify(panel) + "\n\n");
  await page.getByRole("button", { name: "Read latest message" }).tap();
  await page.getByRole("dialog").getByText("Message from room").waitFor();
  await page.keyboard.press("Escape");

  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("Offline", { exact: true }).waitFor();
  assert.equal(await page.getByRole("checkbox", { name: "Reopen Read" }).isDisabled(), true);
  await page.getByRole("button", { name: "Themes, current theme: Canopy" }).tap();
  await page.getByRole("button", { name: "Dune", exact: true }).tap();
  await page.locator('main[data-theme="dune"]').waitFor();
  assert.equal(panel.theme, "canopy");
  await context.setOffline(false);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByText("Connected", { exact: true }).waitFor();
  await page.locator('main[data-theme="canopy"]').waitFor();
  assert.deepEqual(errors, []);
  console.log("Faceplate touch, edit, view, live update and offline checks passed.");
} finally {
  await browser.close();
  server.stop(true);
}
