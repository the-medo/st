import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export async function verifyTokenActivity(page: Page) {
  const full = page.url();
  const history: { day: string; amount: number; currency: string; invoiceEurCents: number | null }[] = [
    { day: "2025-03-01", amount: 2500, currency: "USD", invoiceEurCents: 1995 },
  ];
  let charges = 0;
  await page.route("**/api/wren", route => route.fulfill({ json: { history, tokensPerTonne: 5_000_000_000, connected: true, pending: false, token: "fixture" } }));
  await page.route("**/api/wren/quote", route => route.fulfill({ json: { amount: 2300, currency: "EUR", id: "fixture-quote" } }));
  await page.route("**/api/wren/offset", route => {
    assert.deepEqual(route.request().postDataJSON(), { quote: "fixture-quote" });
    charges++;
    history.unshift({ day: "2026-12-02", amount: 2300, currency: "EUR", invoiceEurCents: null });
    return route.fulfill({ json: { state: "paid" } });
  });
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
  const wren = page.getByRole("complementary", { name: "Wren carbon offsets" });
  const buy = wren.getByRole("button", { name: "Offset 1 tonne" });
  await buy.waitFor();
  await wren.getByText("1 t · €19.95", { exact: true }).waitFor();
  const balance = wren.locator(".wren-balance strong");
  const beforePurchase = parseFloat(await balance.innerText());
  assert.ok(beforePurchase > 1.5 && beforePurchase < 1.6);
  await wren.getByRole("heading", { name: "Behind goal", exact: true }).waitFor();
  const meter = wren.getByRole("meter", { name: "Unpaid toward the next tonne" });
  assert.equal(await meter.getAttribute("aria-valuenow"), "1");
  // The unit stays beside the amount even though the note beside the flower is narrower.
  assert.ok(await balance.evaluate(el => el.getBoundingClientRect().height < parseFloat(getComputedStyle(el).fontSize) * 1.6));
  await buy.click();
  await wren.getByRole("button", { name: "Cancel" }).click();
  assert.equal(charges, 0);
  await buy.click();
  await wren.getByRole("button", { name: "Confirm €23.00" }).click();
  await wren.getByText("€42.95", { exact: true }).waitFor();
  assert.equal(charges, 1);
  await wren.getByRole("heading", { name: "A little behind", exact: true }).waitFor();
  const afterPurchase = await balance.innerText();
  assert.ok(Math.abs(parseFloat(afterPurchase) - beforePurchase + 1) < 0.0001);
  assert.ok(Math.abs(Number(await meter.getAttribute("aria-valuenow")) - (beforePurchase - 1)) < 0.001);
  const trend = page.getByRole("region", { name: "Daily trend" });
  const palette = { codex: "rgb(88, 166, 255)", claude: "rgb(250, 151, 93)", antigravity: "rgb(115, 207, 180)" };
  for (const [agent, color] of Object.entries(palette)) {
    assert.equal(await trend.locator(`.${agent} polyline`).evaluate(el => getComputedStyle(el).stroke), color);
    assert.equal(await trend.locator(`.token-dot.${agent}`).evaluate(el => getComputedStyle(el).backgroundColor), color);
  }
  const overview = page.getByRole("region", { name: "Daily overview" });
  const rows = overview.locator("tbody tr");
  assert.equal(await rows.count(), 10);
  assert.equal(await rows.first().locator("time").getAttribute("datetime"), "2026-12-02");
  const newer = overview.getByRole("button", { name: "Newer days" });
  const older = overview.getByRole("button", { name: "Older days" });
  assert.ok(await newer.isDisabled());
  assert.equal(await overview.locator("footer span").innerText(), "1–10 of 701 days");
  assert.equal(await rows.last().locator("time").getAttribute("datetime"), "2026-11-23");
  await older.click();
  assert.equal(await rows.first().locator("time").getAttribute("datetime"), "2026-11-22");
  await newer.click();
  const quietDay = rows.filter({ has: page.locator('time[datetime="2026-11-30"]') });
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
  const cells = section.locator(".token-cell");
  const readCells = () => cells.evaluateAll(elements => elements.map(el => ({
    total: Number(el.getAttribute("aria-label")!.split(", ").at(-1)!.replace(/ tokens|,/g, "")),
    level: Number(el.getAttribute("data-level")),
  })));
  const daily = await readCells();
  const yearTotal = daily.reduce((acc, cell) => acc + cell.total, 0);
  const positive = daily.map(cell => cell.total).filter(Boolean).sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map(q => positive[Math.floor((positive.length - 1) * q)]!);
  await section.getByRole("button", { name: "Weekly", exact: true }).click();
  const weeks = await readCells();
  assert.ok(weeks.length < 54);
  assert.equal(weeks.reduce((acc, cell) => acc + cell.total, 0), yearTotal);
  for (const { total, level } of weeks)
    assert.equal(level, total ? 1 + cuts.filter(cut => total > cut * 7).length : 0);

  await section.getByRole("button", { name: "Cumulative", exact: true }).click();
  const chart = section.getByRole("img", { name: "Cumulative tokens across all agents" });
  await chart.waitFor();
  assert.equal(await cells.count(), 0);
  const points = await chart.locator("polyline").evaluate(el => Array.from(el.points, p => p.y));
  assert.equal(points.length, daily.length);
  assert.ok(points.every((y, i) => !i || y <= points[i - 1]!));
  assert.ok(points[0]! > points.at(-1)!);
  const detail = section.locator(".token-cumulative-detail");
  const cursor = section.getByRole("slider", { name: "Inspect cumulative tokens by date" });
  const formatted = (n: number) => n.toLocaleString("en-US") + " tokens";
  assert.equal(await detail.locator("strong").innerText(), formatted(yearTotal));
  await cursor.focus();
  await cursor.press("ArrowLeft");
  assert.equal(await detail.locator("time").getAttribute("datetime"), "2026-12-01");
  assert.equal(await detail.locator("strong").innerText(), formatted(yearTotal - daily.at(-1)!.total));
  await cursor.press("Home");
  assert.equal(await detail.locator("strong").innerText(), formatted(daily[0]!.total));
  await cursor.hover();
  assert.ok(Number(await cursor.inputValue()) > 0 && Number(await cursor.inputValue()) < daily.length - 1);
  await cursor.press("End");
  assert.equal(await detail.locator("time").getAttribute("datetime"), "2026-12-02");
  await page.getByRole("combobox", { name: "Activity year" }).selectOption("2025");
  assert.equal(await detail.locator("time").getAttribute("datetime"), "2025-12-31");
  assert.match(await detail.innerText(), /Claude Code 12,500,000,000/);
  await page.getByRole("combobox", { name: "Activity year" }).selectOption("2026");
  await section.getByRole("button", { name: "Daily", exact: true }).click();
  await page.getByRole("button", { name: "7D", exact: true }).click();
  assert.equal(await trend.locator(".codex circle").count(), 7);
  assert.equal(await rows.count(), 10);
  const row = page
    .getByRole("row")
    .filter({ has: page.locator('time[datetime="2026-12-01"]') });
  assert.match(await row.innerText(), /610,000/);
  await older.click();
  await page.getByRole("button", { name: "30D", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Activity year" })
    .selectOption("2025");
  assert.equal(await balance.innerText(), afterPurchase);
  await section
    .getByRole("button", { name: "2025-01-01, 15 tokens", exact: true })
    .waitFor();
  assert.equal(await rows.count(), 10);
  assert.equal(await rows.first().locator("time").getAttribute("datetime"), "2026-11-22");
  await page
    .getByRole("combobox", { name: "Activity year" })
    .selectOption("2026");
  if (process.env.ST_V2_EVIDENCE) {
    await day.hover();
    await page.screenshot({
      path: process.env.ST_V2_EVIDENCE.replace(/\.png$/, "-token-activity.png"),
    });
  }
  // All 701 days were loaded up front, including the oldest partial page.
  const activityRequests = () => page.evaluate(() => performance.getEntriesByType("resource")
    .filter(entry => new URL(entry.name).pathname === "/api/agent-token-activity").length);
  const loaded = await activityRequests();
  for (let nextPage = 2; nextPage <= 70; nextPage++) await older.click();
  assert.equal(await activityRequests(), loaded);
  assert.ok(await older.isDisabled());
  assert.equal(await rows.count(), 1);
  assert.equal(await rows.first().locator("time").innerText(), "Jan 1, 2025");
  assert.equal(await rows.first().locator("td").last().innerText(), "15");
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  assert.equal(page.url(), full);
  await link.click();
  history.push({ day: "2025-02-01", amount: 1800, currency: "USD", invoiceEurCents: null });
  await page.reload();
  await section.waitFor();
  await wren.getByText("Confirmed in EUR").waitFor();
  await wren.getByText("€42.95", { exact: true }).waitFor();
  await wren.getByText("1 t · EUR unavailable (Wren reports US$18.00)").waitFor();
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
