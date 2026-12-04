import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { Artifact } from "../frontend/src/features/artifacts/model";

/** Exercises the host's real Agents and Artifacts routes with synthetic origins. */
export async function verifyArtifactLinks(page: Page) {
  const liveUrl = page.url();
  const thread = "00000000-0000-4000-8000-000000000001";
  const saved = "00000000-0000-4000-8000-000000000099";
  const item = (id: string, title: string, source_chat: string, project = "garden"): Artifact => ({
    id, title, source_chat, project, created: 1, updated: 1, revision: 1,
    published_revision: null, publication_pending: false, share_url: null,
    entrypoint: "plan.txt", mime: "text/plain",
    preview_base: `/api/artifact-preview/${id}/1/`,
  });
  const artifacts = [
    item("planting", "Planting diagram", thread),
    item("watering", "Watering schedule", thread),
    { ...item("saved-plan", "Earlier garden plan", saved), entrypoint: "plan.md", mime: "text/markdown" },
    item("unlinked", "Unlinked garden notes", ""),
    item("orchard", "Orchard layout", "", "orchard"),
  ];
  Object.assign(artifacts[0]!, { mime: "image/svg+xml", entrypoint: "plan.svg", editor: { type: "excalidraw", source: "plan.excalidraw" } });
  Object.assign(artifacts[1]!, { mime: "text/html", entrypoint: "index.html" });
  let detailUnavailable = false;
  const diagram = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500" viewBox="0 0 600 500"><rect width="600" height="500" fill="#eff3ed"/><text x="38" y="60" font-family="sans-serif" font-size="25" fill="#244436">Garden planting plan</text><g fill="#d0e0cb" stroke="#6e9375" stroke-width="2"><rect x="40" y="110" width="230" height="140" rx="12"/><rect x="310" y="110" width="230" height="140" rx="12"/><rect x="40" y="290" width="500" height="140" rx="12"/></g><g font-family="sans-serif" font-size="20" fill="#244436"><text x="72" y="187">Herbs</text><text x="343" y="187">Vegetables</text><text x="72" y="367">Flowers and pollinators</text></g></svg>';
  const html = '<!doctype html><html><meta charset="utf-8"><style>body{margin:0;padding:24px;background:#eff3ed;color:#244436;font:16px system-ui}h1{font-size:24px}button{padding:10px 16px;border:1px solid #6e9375;border-radius:8px;background:#d0e0cb;color:inherit;font:inherit}</style><h1>Watering schedule</h1><p>Herbs · Every morning</p><p>Vegetables · Every other evening</p><button id="water">Watered: 0</button><script>let n=0;document.getElementById("water").onclick=()=>document.getElementById("water").textContent="Watered: "+(++n);try{parent.document.body.dataset.artifactEscaped="yes"}catch{document.body.dataset.isolated="yes"}</script></html>';
  await page.route("**/api/artifact-preview/**", (route) => {
    const path = route.request().url();
    if (path.endsWith(".md")) return route.fulfill({ contentType: "text/markdown", body: "# Spring planting notes" });
    if (path.endsWith(".svg")) return route.fulfill({ contentType: "image/svg+xml", body: diagram });
    return route.fulfill({ contentType: "text/html", body: html });
  });
  const projects = [{ id: "garden", name: "Garden" }, { id: "orchard", name: "Orchard" }];
  await page.route("**/api/artifacts", (route) => route.fulfill({ json: {
    artifacts, projects, token: "synthetic-artifacts-token",
  } }));
  await page.route("**/api/artifacts/*", (route) => {
    if (detailUnavailable) return route.fulfill({ status: 503, json: { error: "Artifact fixture unavailable" } });
    const artifact = artifacts.find((value) => route.request().url().endsWith(`/${value.id}`));
    return artifact ? route.fulfill({ json: {
      ...artifact,
      selected_revision: artifact.revision,
      preview_base: `/api/artifact-preview/${artifact.id}/${artifact.revision}/`,
      manifest: { entrypoint: artifact.entrypoint, files: [{ path: artifact.entrypoint, role: "output", mime: artifact.mime, size: 12, sha256: "" }], editor: artifact.editor },
      history: [{ number: 1, created: 1, note: "Created" }],
    } }) : route.fallback();
  });
  await page.reload();
  const header = page.locator(".st-ovis-root .app-header");
  const toggle = header.getByRole("button", { name: "Artifacts from this conversation (2)", exact: true });
  await toggle.waitFor();
  assert.equal(await toggle.locator('[data-artifact-icon="exhibit"]').count(), 1);
  assert.equal(await page.locator('.st-sidebar a[href="/artifacts"] [data-artifact-icon="exhibit"]').count(), 1);
  const chat = header.getByRole("button", { name: "Chat", exact: true });
  assert((await toggle.boundingBox())!.x < (await chat.boundingBox())!.x, "Artifacts sit left of Chat | Terminal");
  const project = page.locator('[data-st-project="garden"] .medo-project-head');
  await project.hover();
  assert.deepEqual(await project.locator("button, a").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), [
    null, "New conversation in Garden", "Artifacts in Garden", "Actions for project Garden",
  ]);
  const projectLink = project.getByRole("link", { name: "Artifacts in Garden" });
  assert.equal(await projectLink.getAttribute("href"), "/artifacts?project=garden");
  await projectLink.click();
  await page.getByRole("combobox", { name: "Project", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("project"), "garden");
  await page.getByRole("button", { name: /Planting diagram/ }).waitFor();
  assert.equal(await page.locator(".artifact-card").count(), 4);
  await page.reload();
  await page.getByRole("button", { name: /Planting diagram/ }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Project", exact: true }).innerText(), "Garden");
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "Orchard", exact: true }).click();
  await page.getByRole("button", { name: /Orchard layout/ }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("project"), "orchard");
  assert.equal(await page.locator(".artifact-card").count(), 1);
  await page.goBack();
  await page.getByRole("button", { name: /Planting diagram/ }).waitFor();
  assert.equal(await page.locator(".artifact-card").count(), 4);
  await page.goForward();
  await page.getByRole("button", { name: /Orchard layout/ }).waitFor();
  await page.getByRole("button", { name: /Orchard layout/ }).click();
  await page.getByRole("heading", { name: "Orchard layout", exact: true }).waitFor();
  await page.getByRole("button", { name: "All artifacts", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get("project"), "orchard");
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "No project", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get("project"), "");
  await page.reload();
  await page.getByRole("combobox", { name: "Project", exact: true }).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Project", exact: true }).innerText(), "No project");
  assert.equal(await page.locator(".artifact-card").count(), 0);
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "All projects", exact: true }).click();
  await page.getByRole("button", { name: /Orchard layout/ }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has("project"), false);

  await page.goto(liveUrl);
  await toggle.waitFor();
  const composer = page.locator(".composer-text:visible");
  await composer.fill("Keep my draft while I look at an artifact.");
  await toggle.click();
  const list = page.getByRole("navigation", { name: "Conversation artifacts" });
  await list.waitFor();
  assert.deepEqual(await list.getByRole("link").allTextContents(), ["Planting diagramDiagram", "Watering scheduleWeb page"]);
  assert.equal(await list.locator('[data-artifact-type="Diagram"]').count(), 1);
  assert.equal(await list.locator('[data-artifact-type="Web page"]').count(), 1);
  const evidence = process.env.ST_V2_EVIDENCE;
  await project.hover();
  if (evidence) await page.screenshot({ path: evidence.replace(/\.png$/, "-artifact-links.png"), animations: "disabled" });
  await toggle.press("Tab");
  assert(await list.getByRole("link").first().evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden" });
  assert(await toggle.evaluate((el) => el === document.activeElement));
  await toggle.click();
  await list.getByRole("link", { name: /Watering schedule/ }).click();
  const panel = page.getByRole("complementary", { name: "Artifact preview", exact: true });
  await panel.getByRole("heading", { name: "Watering schedule", exact: true }).waitFor();
  assert.equal(page.url(), liveUrl, "Opening an artifact keeps the conversation URL");
  assert.equal(await composer.inputValue(), "Keep my draft while I look at an artifact.");
  const panelBox = (await panel.boundingBox())!, composerBox = (await composer.boundingBox())!;
  assert(panelBox.x >= composerBox.x + composerBox.width, "Artifact preview is beside the chat");
  assert.equal(await panel.locator("iframe").getAttribute("sandbox"), "allow-scripts");
  const frame = panel.frameLocator("iframe");
  await frame.getByRole("button", { name: "Watered: 0" }).click();
  await frame.getByRole("button", { name: "Watered: 1" }).waitFor();
  assert.equal(await frame.locator("body").getAttribute("data-isolated"), "yes");
  assert.equal(await page.locator("body").getAttribute("data-artifact-escaped"), null);
  artifacts[1]!.revision = 2;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await panel.getByText("Web page · Revision 2", { exact: true }).waitFor();
  await frame.getByRole("button", { name: "Watered: 0" }).waitFor();
  assert((await panel.locator("iframe").getAttribute("src"))?.includes("/watering/2/"), "The open preview follows the latest saved revision");
  await panel.getByRole("separator").press("ArrowLeft");
  assert((await panel.boundingBox())!.width > panelBox.width, "The preview can be resized with the keyboard");
  if (evidence) await page.screenshot({ path: evidence.replace(/\.png$/, "-artifact-panel.png"), animations: "disabled" });
  await panel.getByRole("link", { name: "Open in library" }).click();
  await page.getByRole("heading", { name: "Watering schedule", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("id"), "watering");
  await page.goBack();
  await toggle.waitFor();
  assert.equal(await composer.inputValue(), "Keep my draft while I look at an artifact.");
  if (await panel.isVisible()) await panel.getByRole("button", { name: "Close artifact" }).click();
  await toggle.click();
  await list.getByRole("link", { name: /Planting diagram/ }).click();
  await panel.getByRole("img", { name: "Planting diagram" }).waitFor();
  assert.equal(await panel.locator("iframe").count(), 0, "Switching to a diagram removes the previous interactive page");
  detailUnavailable = true;
  await panel.getByRole("button", { name: "Refresh artifact" }).click();
  await panel.getByRole("alert").waitFor();
  assert(await panel.getByRole("img", { name: "Planting diagram" }).isVisible(), "A refresh failure preserves the loaded preview");
  detailUnavailable = false;
  await panel.getByRole("button", { name: "Retry", exact: true }).click();
  await panel.getByRole("alert").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Skills & MCPs", exact: true }).click();
  await page.getByRole("complementary", { name: "Skills & MCPs" }).waitFor();
  await panel.waitFor({ state: "hidden" });
  await toggle.click();
  await list.getByRole("link", { name: /Planting diagram/ }).click();
  await panel.waitFor();
  assert.equal(await page.locator("#resources-panel").count(), 0, "Artifacts take over the shared side panel");
  await panel.getByRole("button", { name: "Close artifact" }).focus();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await composer.fill("");
  artifacts.push({ ...item("new-plan", "New garden plan", thread), mime: "application/pdf", entrypoint: "plan.pdf" });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await header.getByRole("button", { name: "Artifacts from this conversation (3)", exact: true }).waitFor();
  await header.getByRole("button", { name: "Artifacts from this conversation (3)", exact: true }).click();
  assert.equal(await list.locator('[data-artifact-type="PDF"]').count(), 1);
  await page.keyboard.press("Escape");
  artifacts.pop();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await toggle.waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await toggle.click();
  await list.waitFor();
  const bounds = (await list.boundingBox())!;
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 390, "Artifact links fit on a phone");
  if (evidence) await page.screenshot({ path: evidence.replace(/\.png$/, "-artifact-links-mobile.png"), animations: "disabled" });
  await list.getByRole("link", { name: /Planting diagram/ }).click();
  const mobile = page.getByRole("dialog", { name: "Planting diagram", exact: true });
  await mobile.getByRole("img", { name: "Planting diagram" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/agents");
  const mobileBox = (await mobile.boundingBox())!;
  assert(mobileBox.x >= 0 && mobileBox.x + mobileBox.width <= 390, "The artifact dialog fits a phone");
  if (evidence) await page.screenshot({ path: evidence.replace(/\.png$/, "-artifact-panel-mobile.png"), animations: "disabled" });
  await page.goBack();
  await mobile.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, "/agents", "Phone Back closes the preview before leaving the conversation");
  await page.setViewportSize({ width: 1600, height: 1000 });

  const workmodeUrl = new URL(liveUrl);
  workmodeUrl.searchParams.set("workmode", "1");
  await page.goto(workmodeUrl.href);
  await project.hover();
  await projectLink.click();
  await page.getByRole("button", { name: /Planting diagram/ }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("workmode"), "1");
  await page.goBack();
  await toggle.click();
  await list.getByRole("link", { name: /Planting diagram/ }).click();
  await panel.getByRole("heading", { name: "Planting diagram", exact: true }).waitFor();
  await panel.getByRole("link", { name: "Open in library" }).click();
  await page.getByRole("heading", { name: "Planting diagram", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("workmode"), "1");
  const artifactUrl = page.url();
  for (const width of [1600, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const original = page.getByRole("link", { name: "Original conversation", exact: true });
    await original.waitFor();
    assert.equal(await original.getAttribute("href"), `/agents?saved=${thread}&open=1&workmode=1`);
    await original.click();
    await page.waitForURL((url) => url.pathname === "/agents" && !url.searchParams.has("saved") && !url.searchParams.has("open"));
    await composer.waitFor();
    assert.equal(new URL(page.url()).pathname, "/agents");
    assert.equal(new URL(page.url()).searchParams.get("workmode"), "1");
    assert.equal(new URL(page.url()).searchParams.has("saved"), false);
    assert.deepEqual(await page.evaluate(() => Reflect.get(window, "__stOpenedThreads")), [{ threadId: thread }]);
    await composer.fill("Continue from the artifact.");
    if (evidence) await page.screenshot({ path: evidence.replace(/\.png$/, `-artifact-conversation-${width}.png`) });
    await composer.fill("");
    await page.goBack();
    await page.waitForURL(artifactUrl);
    await page.getByRole("heading", { name: "Planting diagram", exact: true }).waitFor();
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(liveUrl);

  // Saved history uses its own conversation ID, even while the prior pane is retained.
  await page.evaluate(() => Reflect.set(window, "__stSavedFixture", true));
  await page.getByRole("button", { name: "Refresh projects", exact: true }).click();
  await page.getByRole("button", { name: "Finished garden plan", exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get("saved") === saved);
  const savedToggle = header.getByRole("button", { name: "Artifacts from this conversation (1)", exact: true });
  await savedToggle.click();
  assert.deepEqual(await list.getByRole("link").allTextContents(), ["Earlier garden planDocument"]);
  await list.getByRole("link", { name: /Earlier garden plan/ }).click();
  await panel.getByRole("heading", { name: "Earlier garden plan", exact: true }).waitFor();
  await panel.frameLocator("iframe").getByRole("heading", { name: "Spring planting notes" }).waitFor();
  await page.getByRole("button", { name: "Fixture conversation", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  await page.goto(new URL("/agents?saved=00000000-0000-4000-8000-000000000088", liveUrl).href);
  await header.locator(".medo-conversation-heading").waitFor();
  assert.equal(await header.getByRole("button", { name: /Artifacts from this conversation/ }).count(), 0);
  await page.unroute("**/api/artifacts");
  await page.unroute("**/api/artifacts/*");
  await page.unroute("**/api/artifact-preview/**");
  await page.goto(liveUrl);
  await composer.waitFor();
  console.log("Artifact links passed: project deep links, history, exact conversation origins, saved chats, draft retention, keyboard and mobile.");
}
