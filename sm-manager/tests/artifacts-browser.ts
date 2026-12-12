import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fixtureApi } from "./v2-fixtures";
import { createGateway } from "../services/web-gateway/gateway";
import { excalidrawFlow } from "./excalidraw-flow";

const cache = join(homedir(), ".cache/ovis-tmp/artifacts");
mkdirSync(cache, { recursive: true });
const temporary = mkdtempSync(join(cache, "qa-"));
const config = join(temporary, "config.json");
const agents = join(temporary, "agents");
mkdirSync(agents);
await Bun.write(
  join(agents, "projects.json"),
  JSON.stringify({
    projects: [
      {
        id: "example-project",
        name: "Example project",
        path: join(temporary, "project"),
        appearance: {
          iconText: "EX",
          titleColor: "#82c9ac",
          iconColor: "#82c9ac",
          borderColor: "#428a75",
        },
      },
      {
        id: "garden",
        name: "Garden",
        path: join(temporary, "garden"),
        appearance: {
          iconText: "G",
          titleColor: "#b8a0e0",
          iconColor: "#b8a0e0",
        },
      },
    ],
  }),
);
await Bun.write(
  config,
  JSON.stringify({
    data_dir: join(temporary, "library"),
    publish_url: "https://artifacts.example.test",
    cli: resolve("scripts/artifacts.py"),
    agents_data_dir: agents,
    codex_home: join(temporary, "codex"),
  }),
);
// Use a real signed browser session. Keep both synthetic HTTPS origins
// on loopback so Playwright's download client can use the same cookies.
const key = join(temporary, "key.pem"), cert = join(temporary, "cert.pem");
execFileSync("openssl", [
  "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
  "-out", cert, "-days", "1", "-subj", "/CN=localhost",
], { stdio: "ignore" });
let gateway: ReturnType<typeof createGateway>;
const ingress = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  tls: { key: Bun.file(key), cert: Bun.file(cert) },
  async fetch(request) {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.delete("tailscale-user-login");
    if (url.hostname === "localhost")
      headers.set("tailscale-user-login", "fixture@example.test");
    return fetch(`http://127.0.0.1:${gateway.port}${url.pathname}${url.search}`, {
      headers,
      method: request.method,
      body: request.body,
      decompress: false,
      redirect: "manual",
    });
  },
});
const base = `https://127.0.0.1:${ingress.port}`;
const fixture = Bun.spawn(["python3", "-u", "tests/serve_v2_fixture.py"], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: "pipe",
  env: {
    ...process.env,
    ST_ARTIFACTS_FIXTURE_CONFIG: config,
    ST_ARTIFACTS_FIXTURE_GATEWAY_PORT: String(ingress.port),
  },
});
const routes = [
  "/api/ui-config",
  "/api/agent-token-activity",
  "/api/wren",
  "/api/snapshot",
  "/api/zed",
  "/api/dbs",
  "/api/health",
  "/api/night-mode",
];
fixture.stdin.write(
  JSON.stringify(
    Object.fromEntries(
      routes.map((path) => [
        path,
        fixtureApi(new URL("https://fixture.test" + path), "GET"),
      ]),
    ),
  ) + "\n",
);
fixture.stdin.end();
const reader = fixture.stdout.getReader();
const port = new TextDecoder().decode((await reader.read()).value).trim();
assert.match(port, /^\d+$/);
const upstream = `http://127.0.0.1:${port}`;
gateway = createGateway({
  port: 0,
  publicOrigin: base,
  ownerLogin: "fixture@example.test",
  ownerAuth: {
    origin: `https://localhost:${ingress.port}`,
    sessionSecret: "synthetic-preview-signing-secret-32-characters",
  },
  monitorOrigin: upstream,
  ovisOrigin: upstream,
});
const local = `http://127.0.0.1:${gateway.port}`;
const browsers = join(homedir(), ".cache/ms-playwright");
const version = readdirSync(browsers)
  .filter((name) => name.startsWith("chromium-"))
  .sort()
  .at(-1)!;
const executable = [
  join(browsers, version, "chrome-linux64/chrome"),
  join(browsers, version, "chrome-linux/chrome"),
].find(existsSync);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.BROWSER_EXECUTABLE ?? executable,
  args: ["--no-sandbox"],
});
const errors: string[] = [];
const html = `<!doctype html><html><head><meta charset="utf-8"><script src="helper.js"></script><style>body{margin:0;padding:56px;background:#f2f3ef;color:#223530;font:18px system-ui}small{color:#608071;letter-spacing:3px}h1{font-size:44px;letter-spacing:-2px;margin:20px 0 12px}.flow{display:flex;align-items:center;gap:20px;margin-top:64px}.box{background:white;border:1px solid #c8d7cb;border-radius:14px;padding:28px;font-size:19px}.arrow{color:#6f8e7b}.legend{margin-top:40px;color:#6a7972}</style></head><body><small>EXAMPLE PROJECT / ARCHITECTURE</small><h1>From idea to artifact</h1><p>A little work, with a lasting place.</p><div class="flow"><div class="box">Create</div><span class="arrow">→</span><div class="box">Keep & improve</div><span class="arrow">→</span><div class="box">Share</div></div><p class="legend">Private by default. Published when ready.</p><script>document.body.dataset.ready='yes';try{parent.document.body.dataset.escape='bad'}catch{document.body.dataset.isolated='yes'}</script></body></html>`;
try {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (e) => errors.push(e.message));
  assert.equal((await fetch(local + "/api/artifacts")).status, 401);
  await page.goto(local + "/artifacts");
  assert.equal(page.url(), base + "/artifacts");
  assert((await page.context().cookies(base)).some(c => c.name === "__Host-st_owner" && c.httpOnly && c.secure));
  await page
    .getByRole("heading", { name: "A home for what you make" })
    .waitFor();
  if (process.env.ST_ARTIFACTS_EVIDENCE)
    await page.screenshot({
      path: join(process.env.ST_ARTIFACTS_EVIDENCE, "artifacts-empty.png"),
    });
  await page.getByRole("button", { name: "Save a file", exact: true }).click();
  await page.getByLabel("Output files").setInputFiles([
    { name: "index.html", mimeType: "text/html", buffer: Buffer.from(html) },
    {
      name: "helper.js",
      mimeType: "text/javascript",
      buffer: Buffer.from(
        "document.documentElement.dataset.bundleReady = 'yes';",
      ),
    },
  ]);
  await page.getByLabel("Title", { exact: true }).fill("Architecture diagram");
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "Project", exact: true })
    .click();
  await page
    .getByRole("option", { name: "Example project", exact: true })
    .click();
  assert.equal(await page.getByLabel("Folder", { exact: true }).count(), 0);
  await page.getByLabel("Editable source").setInputFiles({
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("Private editable notes"),
  });
  await page
    .getByRole("button", { name: "Save artifact", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Architecture diagram", exact: true })
    .waitFor();
  const artifactId = new URL(page.url()).searchParams.get("id")!;
  assert.match(artifactId, /^[a-f0-9]{32}$/);
  const frame = page.frameLocator(".artifact-preview iframe");
  await frame.locator('body[data-ready="yes"][data-isolated="yes"]').waitFor();
  assert.equal(await page.locator("body").getAttribute("data-escape"), null);
  await frame
    .locator('html[data-bundle-ready="yes"]')
    .waitFor({ timeout: 3000 });
  const privatePreview = await page
    .locator(".artifact-preview iframe")
    .getAttribute("src");
  const publicHeaders = {
    host: new URL(base).host,
    origin: "null",
    "sec-fetch-site": "cross-site",
  };
  assert.equal(
    (await fetch(local + privatePreview, { headers: publicHeaders })).status,
    200,
  );
  assert.equal(
    (
      await fetch(
        local + privatePreview!.replace("index.html", "source/notes.md"),
        { headers: publicHeaders },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await fetch(local + privatePreview!.replace(artifactId, "b".repeat(32)), {
        headers: publicHeaders,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(local + "/api/artifacts", {
        headers: publicHeaders,
        redirect: "manual",
      })
    ).status,
    403,
  );

  await page
    .getByRole("button", { name: "Share artifact", exact: true })
    .click();
  await page.getByText("Shared revision 1", { exact: true }).waitFor();
  const share = await page.locator(".artifact-share a").getAttribute("href");
  const checkoutProcess = Bun.spawn(
    [
      "python3",
      "scripts/artifacts.py",
      "--config",
      config,
      "checkout",
      artifactId,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const checkout = JSON.parse(
    await new Response(checkoutProcess.stdout).text(),
  );
  assert.equal(await checkoutProcess.exited, 0);
  await Bun.write(
    join(checkout.directory, "index.html"),
    html.replace("From idea to artifact", "A clearer picture"),
  );
  const save = Bun.spawn(
    [
      "python3",
      "scripts/artifacts.py",
      "--config",
      config,
      "save",
      checkout.directory,
      "--note",
      "Clarified the heading",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  assert.equal(await save.exited, 0, await new Response(save.stderr).text());
  await page.reload();
  await page
    .getByText("Shared revision 1 · You have unpublished changes", {
      exact: true,
    })
    .waitFor();
  await page
    .frameLocator(".artifact-preview iframe")
    .getByRole("heading", { name: "A clearer picture" })
    .waitFor();
  await page.getByRole("button", { name: "Update shared version" }).click();
  await page.getByText("Shared revision 2", { exact: true }).waitFor();
  assert.equal(
    await page.locator(".artifact-share a").getAttribute("href"),
    share,
  );
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .locator(".artifact-history")
    .getByRole("button", { name: /^Revision 1/ })
    .click();
  await page
    .frameLocator(".artifact-preview iframe")
    .getByRole("heading", { name: "From idea to artifact" })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "Republish", exact: true })
      .isDisabled(),
    true,
  );
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await page
    .getByText("Shared revision 2 · You have unpublished changes", {
      exact: true,
    })
    .waitFor();
  await page.getByRole("button", { name: "Stop sharing", exact: true }).click();
  await page
    .getByRole("button", { name: "Share artifact", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Improve with agent", exact: true })
    .click();
  await page.getByLabel("What would you like to change?").fill("Add a legend");
  await page
    .getByRole("button", { name: "Copy instructions", exact: true })
    .click();
  await page.getByLabel("Instructions ready").waitFor();
  const instructions = await page.getByLabel("Instructions ready").inputValue();
  assert(instructions.includes(artifactId));
  assert(instructions.includes(" save "));
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page
    .getByRole("button", { name: "All artifacts", exact: true })
    .click();
  const projectCard = page.getByRole("button", {
    name: /Architecture diagram/,
  });
  await projectCard.waitFor();
  assert.equal(
    await projectCard.locator(".artifact-project-icon").innerText(),
    "EX",
  );
  assert.equal(
    await projectCard
      .locator(".artifact-project-icon")
      .evaluate((el) => getComputedStyle(el).color),
    "rgb(130, 201, 172)",
  );
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  if (process.env.ST_ARTIFACTS_EVIDENCE)
    await page.screenshot({
      path: join(process.env.ST_ARTIFACTS_EVIDENCE, "projects-and-icons.png"),
    });
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.searchParams.get("project") === "garden");
  await projectCard.waitFor({ state: "hidden" });
  assert.equal(
    await page.locator(".artifact-card").count(),
    0,
    "An empty registered project can be selected",
  );
  await page
    .getByRole("combobox", { name: "Project", exact: true })
    .press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await projectCard.click();
  await page.getByRole("button", { name: "Organize", exact: true }).click();
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  await page.getByRole("option", { name: "No project", exact: true }).click();
  await page.getByRole("button", { name: "Save details", exact: true }).click();
  await page
    .getByRole("button", { name: "All artifacts", exact: true })
    .click();
  await page.getByRole("button", { name: /Architecture diagram/ }).waitFor();
  assert.equal(new URL(page.url()).searchParams.has("id"), false);
  await page.getByRole("combobox", { name: "Project", exact: true }).click();
  assert.equal(
    await page.getByRole("option").count(),
    4,
    "All Agents projects appear even when they have no artifacts",
  );
  await page.getByRole("option", { name: "No project", exact: true }).click();
  assert.equal(await page.locator(".artifact-card").count(), 1);
  await page
    .frameLocator(".artifact-thumbnail iframe")
    .getByRole("heading", { name: "From idea to artifact" })
    .waitFor();
  if (process.env.ST_ARTIFACTS_EVIDENCE)
    await page.screenshot({
      path: join(process.env.ST_ARTIFACTS_EVIDENCE, "artifacts-gallery.png"),
    });
  await page.getByRole("button", { name: /Architecture diagram/ }).click();
  await page
    .frameLocator(".artifact-preview iframe")
    .getByRole("heading", { name: "From idea to artifact" })
    .waitFor();
  if (process.env.ST_ARTIFACTS_EVIDENCE)
    await page.screenshot({
      path: join(process.env.ST_ARTIFACTS_EVIDENCE, "artifacts-detail.png"),
    });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "All artifacts", exact: true })
    .click();
  await page.getByRole("button", { name: /Architecture diagram/ }).waitFor();
  await page
    .frameLocator(".artifact-thumbnail iframe")
    .getByRole("heading", { name: "From idea to artifact" })
    .waitFor();
  if (process.env.ST_ARTIFACTS_EVIDENCE)
    await page.screenshot({
      path: join(process.env.ST_ARTIFACTS_EVIDENCE, "artifacts-mobile.png"),
    });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    JSON.stringify(
      await page.evaluate(() =>
        [...document.querySelectorAll("body *")]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && r.right > innerWidth + 1;
          })
          .map((e) => ({
            tag: e.tagName,
            class: e.className,
            right: e.getBoundingClientRect().right,
          }))
          .slice(0, 12),
      ),
    ),
  );
  const markdown = "# Colleague handoff\n\nRead the **deployment notes**.\n\n" +
    "| Service | Status |\n| --- | --- |\n| API | Ready |\n\n![Flow](flow.svg)\n";
  await page.getByRole("button", { name: "Save a file", exact: true }).click();
  await page.getByLabel("Output files").setInputFiles([
    { name: "handoff.md", mimeType: "text/markdown", buffer: Buffer.from(markdown) },
    { name: "flow.svg", mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"></svg>') },
  ]);
  await page.getByRole("button", { name: "Save artifact", exact: true }).click();
  const markdownFrame = page.frameLocator(".artifact-preview iframe");
  await markdownFrame.getByRole("heading", { name: "Colleague handoff" }).waitFor();
  assert.equal(await markdownFrame.locator("strong").innerText(), "deployment notes");
  await markdownFrame.getByRole("cell", { name: "Ready" }).waitFor();
  await markdownFrame.getByRole("img", { name: "Flow" }).evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await page.locator(".artifact-preview iframe").getAttribute("sandbox"), "");
  const download = await page.getByRole("link", { name: "Download", exact: true }).getAttribute("href");
  assert.equal(await (await page.request.get(base + download)).text(), markdown);

  await excalidrawFlow(page, base, config, temporary);
  assert.deepEqual(errors, []);
  console.log(
    "Artifact browser flow passed: import, isolated preview, revise, publish, restore, revoke, improve, organize, responsive gallery.",
  );
} finally {
  await browser.close();
  ingress.stop(true);
  gateway.stop(true);
  fixture.kill();
  await fixture.exited;
  rmSync(temporary, { recursive: true, force: true });
}
