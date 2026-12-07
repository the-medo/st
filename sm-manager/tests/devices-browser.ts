import assert from "node:assert/strict";
import type { Page } from "playwright-core";

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function device(id: number, name: string, category: string | null, extra: object = {}) {
  return {
    id,
    note_id: 100 + id,
    name,
    brand: null,
    model: null,
    category,
    status: "owned",
    summary: `${name} summary`,
    location: null,
    serial_number: null,
    shop: null,
    order_number: null,
    purchased_on: null,
    price: null,
    currency: null,
    warranty_until: null,
    product_url: null,
    support_url: null,
    thumbnail_url: null,
    created_at: 0,
    updated_at: 0,
    version: 1,
    documents: [],
    ...extra,
  };
}

const devices = [
  ...Array.from({ length: 25 }, (_, i) =>
    device(i + 1, `Pedal ${String(i + 1).padStart(2, "0")}`, "Music", i === 0 ? { status: "sold" } : {}),
  ),
  device(30, "Router", "Network", {
    thumbnail_url: "/notes/api/attachments/router-image",
    documents: [{ paperless_id: 9, kind: "manual", title: "Router manual", language: "en", source_url: null, added_at: 0, url: null }],
  }),
  device(31, "Lamp", null),
];

/** The homescreen card, section overview, section paging and a thumbnail. */
export async function verifyDevices(page: Page, base: string) {
  await page.route("**/notes/api/attachments/router-image", (route) =>
    route.fulfill({ body: PIXEL, contentType: "image/png" }),
  );
  await page.route(/\/devices\/api(\/\d+)?(\?.*)?$/, (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/")[3]);
    if (!id)
      return route.fulfill({
        json: { devices, categories: ["Music", "Network"], paperless_url: null, notebook: "Devices" },
      });
    const found = devices.find((d) => d.id === id);
    return found
      ? route.fulfill({ json: { ...found, note: null, paperless_url: null } })
      : route.fulfill({ status: 404, json: { error: "Unknown device" } });
  });

  await page.goto(base);
  const card = page.getByRole("region", { name: "Your services" }).getByRole("link", { name: /Devices/ });
  assert.equal(await card.getAttribute("href"), "/devices");
  assert.equal(await page.locator(".st-sidebar a[href='/devices']").count(), 0);
  await card.click();
  await page.waitForURL(base + "/devices");

  const music = page.getByRole("region", { name: "Music" });
  await music.getByText("25 devices").waitFor();
  assert.equal(await music.locator(".st-devices-mini").count(), 5);
  assert.equal(
    await music.locator(".st-devices-mini strong").first().textContent(),
    "Pedal 02",
    "Sold devices come after the ones still at home",
  );
  assert.deepEqual(
    await page.locator(".st-devices-box-title strong").allTextContents(),
    ["Music", "Network", "Uncategorized"],
  );
  const heights = await page
    .locator(".st-devices-box")
    .evaluateAll((boxes) => boxes.map((box) => Math.round(box.getBoundingClientRect().height)));
  assert.equal(new Set(heights).size, 1, `Every section box has the same height: ${heights}`);
  await page
    .getByRole("region", { name: "Network" })
    .locator('img[src="/notes/api/attachments/router-image"]')
    .waitFor();

  await music.getByRole("link", { name: "Show all 25" }).click();
  await page.waitForURL(base + "/devices?category=Music");
  await page.locator(".st-devices-row").nth(19).waitFor();
  assert.equal(await page.locator(".st-devices-row").count(), 20);
  await page.getByRole("button", { name: "Show more (5 more)" }).click();
  assert.equal(await page.locator(".st-devices-row").count(), 25);

  await page.getByRole("link", { name: /Pedal 25/ }).click();
  await page.waitForURL(base + "/devices/25?category=Music");
  await page.getByRole("heading", { name: "Pedal 25", level: 2 }).waitFor();

  await page.getByRole("link", { name: "All sections" }).click();
  await page.waitForURL(base + "/devices");
  await page.getByRole("searchbox", { name: "Search devices" }).fill("router");
  await page.getByRole("link", { name: /Router/ }).click();
  await page.getByRole("link", { name: "Router manual" }).or(page.getByText("Router manual")).first().waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/devices");
  await music.waitFor();
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "The devices overview fits a phone",
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.unroute("**/notes/api/attachments/router-image");
  await page.unroute(/\/devices\/api(\/\d+)?(\?.*)?$/);
}
