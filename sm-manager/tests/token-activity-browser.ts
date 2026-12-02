import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export async function verifyTokenActivity(page: Page) {
  const full = page.url();
  const link = page.getByRole("link", { name: "Token activity", exact: true });
  const toggle = page.getByRole("button", { name: "Active chats", exact: true });
  assert.equal((await toggle.innerText()).trim(), "");
  assert.equal(await toggle.evaluate(el => el.parentElement?.tagName), "FOOTER");
  assert.equal(await toggle.evaluate(el => el.nextElementSibling?.getAttribute("aria-label")), "Token activity");
  await toggle.click();
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await link.click();
  const section = page.getByRole("region", { name: "Activity calendar" });
  await section.waitFor();
  assert.equal(new URL(page.url()).pathname, "/agents/token-activity");
  const trend = page.getByRole("region", { name: "Daily trend" });
  const palette = { codex: "rgb(88, 166, 255)", claude: "rgb(250, 151, 93)", antigravity: "rgb(115, 207, 180)" };
  for (const [agent, color] of Object.entries(palette)) {
    assert.equal(await trend.locator(`.${agent} polyline`).evaluate(el => getComputedStyle(el).stroke), color);
    assert.equal(await trend.locator(`.token-dot.${agent}`).evaluate(el => getComputedStyle(el).backgroundColor), color);
  }
  const overview = page.getByRole("region", { name: "Daily overview" });
  const rows = overview.locator("tbody tr");
  assert.equal(await rows.count(), 701);
  assert.equal(await rows.first().locator("time").getAttribute("datetime"), "2026-12-02");
  assert.equal(await rows.last().locator("time").innerText(), "Jan 1, 2025");
  assert.equal(await rows.last().locator("td").last().innerText(), "15");
  const quietDay = rows.filter({ has: page.locator('time[datetime="2025-12-31"]') });
  assert.deepEqual(await quietDay.locator("td").allTextContents(), ["0", "0", "0", "0"]);
  const day = section.getByRole("button", {
    name: "2026-12-01, 610,000 tokens",
    exact: true,
  });
  await day.hover();
  const tooltip = page.getByRole("tooltip");
  assert.match(await tooltip.innerText(), /Codex\s+400,000/);
  assert.match(await tooltip.innerText(), /Claude Code\s+200,000/);
  assert.match(await tooltip.innerText(), /Antigravity\s+10,000/);
  await day.focus();
  await page.keyboard.press("ArrowDown");
  assert.match(await tooltip.innerText(), /Dec 2, 2026/);
  await page.keyboard.press("Escape");
  assert.equal(await tooltip.count(), 0);
  await section.getByRole("button", { name: "Weekly", exact: true }).click();
  assert.ok((await section.locator(".token-cell").count()) < 54);
  await section
    .getByRole("button", { name: "Cumulative", exact: true })
    .click();
  await section.locator(".token-cell").last().hover();
  assert.match(await tooltip.innerText(), /Jan 1 – Dec 2/);
  await section.getByRole("button", { name: "Daily", exact: true }).click();
  await page.getByRole("button", { name: "7D", exact: true }).click();
  assert.equal(await trend.locator(".codex circle").count(), 7);
  assert.equal(await rows.count(), 701);
  const row = page
    .getByRole("row")
    .filter({ has: page.locator('time[datetime="2026-12-01"]') });
  assert.match(await row.innerText(), /610,000/);
  await page.getByRole("button", { name: "30D", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Activity year" })
    .selectOption("2025");
  await section
    .getByRole("button", { name: "2025-01-01, 15 tokens", exact: true })
    .waitFor();
  assert.equal(await rows.count(), 701);
  assert.equal(await rows.first().locator("time").getAttribute("datetime"), "2026-12-02");
  await page
    .getByRole("combobox", { name: "Activity year" })
    .selectOption("2026");
  if (process.env.ST_V2_EVIDENCE) {
    await day.hover();
    await page.screenshot({
      path: process.env.ST_V2_EVIDENCE.replace(/\.png$/, "-token-activity.png"),
    });
  }
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  assert.equal(page.url(), full);
  await link.click();
  await page.reload();
  await section.waitFor();
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await section.locator(".token-cell").last().click();
  await tooltip.waitFor();
  const bounds = await tooltip.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await page.setViewportSize(size);
  await page.goto(full);
  await link.waitFor();
}
