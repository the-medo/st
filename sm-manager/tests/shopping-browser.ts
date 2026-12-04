import assert from "node:assert/strict";
import type { Page } from "playwright-core";

export async function verifyShoppingTooltips(page: Page, base: string) {
  await page.goto(base);
  const card = page.getByRole("region", { name: "Your services" })
    .getByRole("link", { name: /Shopping stats/ });
  assert.equal(await card.getAttribute("href"), "/shopping-stats");
  assert.equal(await page.locator(".st-sidebar a[href='/shopping-stats']").count(), 0);
  await card.click();
  await page.waitForURL(base + "/shopping-stats");
  const plot = page.getByRole("slider", { name: "Spending by month" });
  const tooltip = page.getByRole("tooltip");
  await plot.waitFor();
  await page.getByRole("heading", { name: "Shopping stats" }).hover();
  const background = () =>
    plot.evaluate((el) => getComputedStyle(el).background);
  const idle = await background();
  assert.equal(
    await plot.evaluate((el) => getComputedStyle(el).colorScheme),
    await page
      .locator(".shopping-page")
      .evaluate((el) => getComputedStyle(el).colorScheme),
    "The spending chart follows the shopping page theme",
  );
  await plot.hover();
  await tooltip.waitFor();
  assert.equal(await background(), idle);
  const tipBackground = () =>
    tooltip.evaluate((el) => getComputedStyle(el).backgroundColor);
  const chartTipBackground = await tipBackground();
  await plot.press("End");
  assert.match(await tooltip.innerText(), /March 2026\s+72 Kč\s+1 purchase/);
  await plot.press("Escape");
  await tooltip.waitFor({ state: "hidden" });

  const day = page.locator(
    '.shop-cells button[data-date="2026-03-03"]:visible',
  );
  await plot.press("Home");
  await day.hover();
  await tooltip.waitFor();
  assert.equal(await tipBackground(), chartTipBackground);
  assert.match(await tooltip.innerText(), /Mar 3, 2026\s+72 Kč\s+1 purchase/);
  assert.equal(
    await day.getAttribute("aria-describedby"),
    await tooltip.getAttribute("id"),
  );
  await day.press("ArrowDown");
  assert.match(await tooltip.innerText(), /Mar 4, 2026\s+0 Kč\s+0 purchases/);
  await page.getByRole("heading", { name: "Shopping calendar" }).hover();
  await tooltip.waitFor({ state: "hidden" });

  await page
    .locator(".shop-tabs")
    .getByRole("button", { name: "Items" })
    .click();
  await page.getByRole("slider", { name: "Price per pack" }).focus();
  await tooltip.waitFor();
  assert.match(await tooltip.innerText(), /36 Kč \/ pack\s+1 purchase/);
}
