import assert from "node:assert/strict";
import type { Page } from "playwright-core";

const history = {
  connected: true, updated: Math.floor(Date.now() / 1000), since: "2022-08-01", tons: 12.5, inProgressTons: 0.12,
  equivalents: { treesPerYear: 10.4, kmDriven: 49_800, flights: 9.6 },
  paidUsdCents: 31_250,
  years: [
    { year: "2025", tons: { subscription: 7.5 } },
    { year: "2026", tons: { subscription: 2, flight: 2, tokens: 1 } },
  ],
  months: [
    { month: "2025-03", tons: { subscription: 7.5 } },
    { month: "2026-02", tons: { subscription: 2 } },
    { month: "2026-08", tons: { flight: 2, tokens: 1 } },
  ],
  purchases: Array.from({ length: 10 }, (_, i) => ({
    day: `2026-0${(i % 9) + 1}-15`, tons: 1.25, usdCents: 3125,
    kinds: i === 0 ? ["tokens", "custom"] : ["subscription"],
    certificate: i === 0 ? "https://www.wren.co/certificate/fixture" : null,
  })),
  projects: [
    { name: "Adipic acid nitrous oxide abatement", tons: 9, url: "https://www.wren.co/projects/adipic-acid" },
    { name: "Brand new project", tons: 1.5, url: null },
  ],
  earlierProjectsTons: 2,
};

/** Enter the Wren page from the token activity panel and check its links, chart and layout. */
export async function verifyWrenPage(page: Page) {
  const reads: string[] = [];
  await page.route("**/api/wren/history*", route => {
    reads.push(new URL(route.request().url()).search);
    return route.fulfill({ json: { ...history, updated: history.updated + reads.length } });
  });
  const start = page.url();
  await page.goto(new URL("/agents/token-activity", start).href);
  await page.getByRole("link", { name: "Wren: all offsets and projects" }).click();
  await page.waitForURL(url => url.pathname === "/wren");
  await page.getByRole("heading", { name: "Wren", level: 1 }).waitFor();
  await page.getByText("12.50 t CO₂e", { exact: true }).waitFor();
  await page.getByText("offset since August 2022 · 0.12 t being certified").waitFor();
  await page.getByText("$312.50", { exact: true }).waitFor();
  await page.getByText("paid in 10 purchases · about $25.00 per tonne").waitFor();
  // The console's CSP blocks waitForFunction, so poll the title from the test.
  for (let i = 0; i < 50 && await page.title() !== "ST · Wren"; i++) await page.waitForTimeout(100);
  assert.equal(await page.title(), "ST · Wren");

  const adipic = page.getByRole("link", { name: "Adipic acid nitrous oxide abatement" });
  assert.equal(await adipic.getAttribute("href"), "https://www.wren.co/projects/adipic-acid");
  assert.equal(await adipic.getAttribute("target"), "_blank");
  assert.equal(await adipic.getAttribute("rel"), "noopener noreferrer");
  assert.equal(await page.getByRole("link", { name: "Brand new project" }).count(), 0);
  assert.equal(await page.getByRole("link", { name: "Earlier projects, since retired" }).getAttribute("href"), "https://www.wren.co/projects");
  assert.equal(await page.getByRole("link", { name: "Certificate" }).getAttribute("href"), "https://www.wren.co/certificate/fixture");
  await page.getByText("Tokens + Custom period").waitFor();

  const year = page.getByRole("button", { name: "2026: 5.00 t (Subscription 2.00 t, Flights 2.00 t, Tokens 1.00 t). Show its months" });
  await year.focus();
  assert.ok(await year.locator(".wren-bar-tip").isVisible());
  // The legend lists only reasons that appear in the chart.
  assert.deepEqual(await page.locator(".wren-legend li").allInnerTexts(), ["Subscription", "Flights", "Tokens"]);
  await year.click();
  await page.getByRole("heading", { name: "2026 by month" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("year"), "2026");
  assert.equal(await page.locator(".wren-bars > li").count(), 12);
  await page.getByRole("img", { name: "August 2026: 3.00 t (Flights 2.00 t, Tokens 1.00 t)" }).waitFor();
  await page.getByRole("img", { name: "March 2026: 0.00 t" }).waitFor();
  await page.getByText("5.00 t · 10 purchases · $312.50").waitFor();
  assert.ok(await page.getByRole("button", { name: "Next year" }).isDisabled());
  await page.getByRole("button", { name: "Previous year" }).click();
  await page.getByRole("heading", { name: "2025 by month" }).waitFor();
  assert.ok(await page.getByRole("button", { name: "Previous year" }).isDisabled());
  await page.getByRole("button", { name: "All years" }).click();
  await page.getByRole("heading", { name: "Tonnes per year" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("year"), null);
  await page.getByRole("button", { name: /^2025: .*Show its months$/ }).click();
  await page.getByRole("heading", { name: "2025 by month" }).waitFor();

  const rows = page.locator(".wren-purchases tbody tr");
  assert.equal(await rows.count(), 8);
  // The page's own row highlight replaces the console's navy one.
  await rows.nth(1).hover();
  assert.notEqual(await rows.nth(1).evaluate(row => getComputedStyle(row).backgroundColor), "rgb(34, 52, 72)");
  await page.getByRole("button", { name: "Show all 10" }).click();
  assert.equal(await rows.count(), 10);
  const refreshed = page.waitForRequest(request => request.url().includes("/api/wren/history?refresh=1"));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await refreshed;
  await page.getByText(/^Updated from Wren today at \d\d:\d\d, and again daily\./).waitFor();
  assert.ok(reads.some(query => query.startsWith("?refresh=1")));
  await page.getByRole("complementary", { name: "Token goal" }).getByRole("button", { name: "Offset 1 tonne" }).waitFor();

  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize(size);
  await page.getByRole("button", { name: "Back" }).click();
  await page.waitForURL(url => url.pathname === "/agents/token-activity");
  await page.unroute("**/api/wren/history*");
  await page.goto(start);
}
