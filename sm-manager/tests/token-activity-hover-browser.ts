import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { fixtureApi } from "./v2-fixtures";

const fixture = Bun.spawn(["python3", "tests/serve_v2_fixture.py"], {
  stdin: "pipe", stdout: "pipe", stderr: "inherit",
});
fixture.stdin.write(JSON.stringify(Object.fromEntries(
  ["ui-config", "snapshot", "history", "zed", "dbs", "artifacts", "agent-token-activity", "wren"].map(name =>
    [`/api/${name}`, fixtureApi(new URL(`http://fixture/api/${name}`), "GET")]),
)) + "\n");
fixture.stdin.end();
const first = await fixture.stdout.getReader().read();
const port = Number(new TextDecoder().decode(first.value).trim());
if (!port) throw new Error("Fixture server did not start");
const cache = join(homedir(), ".cache/ms-playwright");
const folder = readdirSync(cache).filter(name => name.startsWith("chromium-")).sort().at(-1)!;
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXECUTABLE ??
    [join(cache, folder, "chrome-linux64/chrome"), join(cache, folder, "chrome-linux/chrome")].find(existsSync),
  headless: true, args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  const url = `http://127.0.0.1:${port}/agents/token-activity`;
  await page.goto(url);
  const calendar = page.getByRole("region", { name: "Activity calendar" });
  const trend = page.getByRole("region", { name: "Daily trend" });
  const slider = trend.getByRole("slider", { name: "Inspect daily tokens by date" });
  const tooltip = page.getByRole("tooltip");
  const highlighted = calendar.locator('[data-highlighted="true"]');
  const marker = trend.locator(".token-chart-selection");
  const band = trend.locator(".token-chart-band");
  const day = calendar.getByRole("button", { name: "2026-12-01, 610,000 tokens", exact: true });
  const hoverDate = async (index: number, last: number) => {
    await slider.scrollIntoViewIfNeeded();
    const box = (await slider.boundingBox())!;
    await slider.hover({ position: { x: Math.max(0.1, Math.min(box.width - 0.1, box.width * index / last)), y: box.height / 2 } });
  };
  const assertDate = async (date: string) => {
    await marker.waitFor();
    assert.equal(await marker.getAttribute("data-date"), date);
    assert.match(await highlighted.getAttribute("aria-label") ?? "", new RegExp(date));
  };
  const leave = async () => {
    await page.getByRole("heading", { name: "Token activity", exact: true }).hover();
    await tooltip.waitFor({ state: "hidden" });
    assert.equal(await highlighted.count(), 0);
    assert.equal(await marker.count(), 0);
    assert.equal(await band.count(), 0);
  };

  await hoverDate(28, 29);
  await assertDate("2026-12-01");
  assert.match(await tooltip.innerText(), /Dec 1, 2026/);
  assert.match(await tooltip.innerText(), /Codex\s+400,000/);
  assert.match(await tooltip.innerText(), /Claude Code\s+200,000/);
  assert.match(await tooltip.innerText(), /Antigravity\s+10,000/);
  assert.match(await tooltip.innerText(), /Total\s+610,000/);
  await leave();
  await day.hover();
  await assertDate("2026-12-01");
  assert.equal(await tooltip.getAttribute("id"), "token-map-detail");
  await leave();

  // Old calendar dates temporarily move the chart window, then restore it.
  await calendar.getByRole("button", { name: "2026-01-01, 0 tokens", exact: true }).hover();
  await assertDate("2026-01-01");
  assert.match(await trend.locator("header p").innerText(), /Jan 1 – Jan 30/);
  await leave();
  assert.match(await trend.locator("header p").innerText(), /Nov 3 – Dec 2/);
  // Moving from a keyboard-inspected calendar date into its chart keeps that window steady.
  await calendar.getByRole("button", { name: /^2026-10-31,/ }).focus();
  assert.match(await trend.locator("header p").innerText(), /Oct 2 – Oct 31/);
  await hoverDate(14, 29);
  await assertDate("2026-10-16");
  await hoverDate(15, 29);
  await assertDate("2026-10-17");
  assert.match(await trend.locator("header p").innerText(), /Oct 2 – Oct 31/);
  await leave();

  await calendar.getByRole("button", { name: "Weekly", exact: true }).click();
  const week = calendar.getByRole("button", { name: /^2026-11-30 to 2026-12-02,/ });
  await week.hover();
  assert.equal(await band.getAttribute("data-start"), "2026-11-30");
  assert.equal(await band.getAttribute("data-end"), "2026-12-02");
  assert.ok(Number(await band.getAttribute("width")) > 0);
  assert.equal(await marker.count(), 0);
  if (process.env.ST_V2_EVIDENCE) await page.screenshot({ path: process.env.ST_V2_EVIDENCE.replace(/\.png$/, "-weekly.png") });
  await hoverDate(28, 29);
  assert.equal(await highlighted.getAttribute("aria-label"), await week.getAttribute("aria-label"));
  assert.equal(await marker.getAttribute("data-date"), "2026-12-01");
  assert.equal(await band.count(), 0);
  await leave();
  await calendar.getByRole("button", { name: /^2026-01-01 to 2026-01-04,/ }).hover();
  assert.equal(await band.getAttribute("data-start"), "2026-01-01");
  assert.equal(await band.getAttribute("data-end"), "2026-01-04");
  await leave();

  await calendar.getByRole("button", { name: "Daily", exact: true }).click();
  await slider.focus();
  await slider.press("ArrowLeft");
  await assertDate("2026-12-01");
  await slider.press("Home");
  await assertDate("2026-11-03");
  await slider.press("End");
  await assertDate("2026-12-02");
  await slider.press("Escape");
  assert.equal(await tooltip.count(), 0);
  assert.equal(await highlighted.count(), 0);
  await slider.press("ArrowLeft");
  await slider.press("Tab");
  assert.equal(await tooltip.count(), 0);
  assert.equal(await highlighted.count(), 0);

  for (const [label, last] of [["7D", 6], ["90D", 89], ["Year", 335]] as const) {
    await trend.getByRole("button", { name: label, exact: true }).click();
    await hoverDate(last - 1, last);
    await assertDate("2026-12-01");
    await hoverDate(last - 2, last);
    await assertDate("2026-11-30");
    assert.match(await tooltip.innerText(), /Total\s+0$/);
  }
  await page.getByRole("combobox", { name: "Activity year" }).selectOption("2025");
  assert.equal(await tooltip.count(), 0);
  assert.equal(await highlighted.count(), 0);
  await hoverDate(0, 364);
  await assertDate("2025-01-01");
  await page.getByRole("combobox", { name: "Activity year" }).selectOption("2026");
  await trend.getByRole("button", { name: "30D", exact: true }).click();

  await calendar.getByRole("button", { name: "Cumulative", exact: true }).click();
  const cumulative = calendar.getByRole("slider", { name: "Inspect cumulative tokens by date" });
  await cumulative.focus();
  await cumulative.press("ArrowLeft");
  assert.equal(await marker.getAttribute("data-date"), "2026-12-01");
  await cumulative.press("Home");
  assert.equal(await marker.getAttribute("data-date"), "2026-01-01");
  await cumulative.press("Escape");
  await hoverDate(28, 29);
  assert.equal(await calendar.locator(".token-chart-selection").getAttribute("data-date"), "2026-12-01");
  await calendar.getByRole("button", { name: "Daily", exact: true }).click();
  await hoverDate(28, 29);
  if (process.env.ST_V2_EVIDENCE) await page.screenshot({ path: process.env.ST_V2_EVIDENCE.replace(/\.png$/, "-desktop.png") });
  await page.setViewportSize({ width: 390, height: 850 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await trend.getByRole("button", { name: "Year", exact: true }).click();
  for (const index of [0, 335]) {
    await hoverDate(index, 335);
    const box = (await tooltip.boundingBox())!;
    assert.ok(box.x >= 0 && box.x + box.width <= 390);
    assert.ok(await highlighted.evaluate(el => {
      const box = el.getBoundingClientRect();
      const viewport = el.closest(".token-map-scroll")!.getBoundingClientRect();
      return box.left >= viewport.left - 1 && box.right <= viewport.right + 1;
    }));
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  if (process.env.ST_V2_EVIDENCE) await page.screenshot({ path: process.env.ST_V2_EVIDENCE });

  const touch = await browser.newPage({ viewport: { width: 390, height: 850 }, hasTouch: true });
  await touch.goto(url);
  const touchSlider = touch.getByRole("slider", { name: "Inspect daily tokens by date" });
  await touchSlider.scrollIntoViewIfNeeded();
  await touchSlider.tap();
  await touch.getByRole("tooltip").waitFor();
  assert.match(await touch.getByRole("tooltip").innerText(), /Nov 18, 2026/);
  assert.equal(await touch.locator('.token-cell[data-highlighted="true"]').count(), 1);
  await touch.getByRole("heading", { name: "Daily trend", exact: true }).tap();
  assert.equal(await touch.getByRole("tooltip").count(), 0);
  assert.equal(await touch.locator('.token-cell[data-highlighted="true"]').count(), 0);

  // A new year with only one recorded day still has an inspectable point.
  await page.route("**/api/agent-token-activity", route => route.fulfill({ json: {
    today: "2026-01-01", timezone: "Europe/Paris", days: {}, updated_at: 1, errors: [], indexing: false,
  } }));
  await page.reload();
  await slider.hover();
  await assertDate("2026-01-01");
  assert.match(await tooltip.innerText(), /Total\s+0$/);
  console.log("Token activity hover passed: both directions, tooltips, weekly ranges, old dates, range/year changes, keyboard, mobile, touch, and a single quiet day.");
} finally {
  await browser.close();
  fixture.kill();
}
