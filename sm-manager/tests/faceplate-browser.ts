import type { Browser } from "playwright-core";
import assert from "node:assert/strict";

export async function verifyFaceplatePolling(browser: Browser, base: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let captures = 0;
  await page.route("**/api/faceplate", async (route) => {
    captures++;
    await route.fulfill({ contentType: "application/json", body: "null" });
  });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.goto(base);
  await page.clock.runFor(10000);
  assert.equal(captures, 0, "Home does not request screenshots");
  const first = page.waitForResponse("**/api/faceplate");
  await page.goto(`${base}/faceplate`);
  await first;
  await page.getByText("Waiting for the first capture from the front screen.").waitFor();
  assert.equal(captures, 1, "Opening Faceplate requests its first frame");
  await page.clock.runFor(4999);
  assert.equal(captures, 1, "No capture before five seconds");
  const next = page.waitForResponse("**/api/faceplate");
  await page.clock.runFor(1);
  await next;
  assert.equal(captures, 2);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(15000);
  assert.equal(captures, 2, "Hidden Faceplate tabs stop capture requests");
  await page.goto(base);
  await page.clock.runFor(10000);
  assert.equal(captures, 2, "Leaving Faceplate cancels its polling");
  await context.close();
  console.log("Faceplate captures only while visible, at five-second intervals.");
}
