import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { ui } from "./v2-fixtures";

export async function verifyAudiobookshelf(page: Page, base: string) {
  const path = "/audiobookshelf";
  const url = "https://books.example.test/audiobookshelf/";
  const books = { name: "Audiobookshelf", url: path, category: "Media", icon: "headphones", tone: "amber", description: "Listen" };
  const frame = page.locator('iframe[title="Audiobookshelf"]');
  const rail = page.locator(".st-sidebar");
  const sidebarLink = rail.getByRole("link", { name: books.name });
  await page.goto(base + path);
  await page.getByText("Audiobookshelf is not configured on this instance.").waitFor();
  assert.equal(await sidebarLink.count(), 0);

  let loads = 0;
  let category = "Media";
  await page.route("**/api/ui-config", route => route.fulfill({ json: {
    ...ui, audiobookshelf_url: url, services: [
      { ...books, category },
      { ...books, name: "Jellyfin", url: "https://video.example.test/" },
    ],
  } }));
  // A silent, local media stream lets the browser exercise playback without a real library.
  await page.route(url, route => {
    loads++;
    return route.fulfill({
      contentType: "text/html",
      body: `<button onclick="play()">Play</button><audio></audio><script>
        const context = new AudioContext();
        const stream = context.createMediaStreamDestination();
        const audio = document.querySelector("audio");
        audio.srcObject = stream.stream;
        function play() { context.resume(); audio.play(); }
      </script>`,
    });
  });
  try {
    await page.goto(base + "/?workmode=1");
    const map = page.getByRole("region", { name: "Media server" });
    const link = map.getByRole("link", { name: books.name });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), path + "?workmode=1");
    assert.equal(await map.getByRole("link", { name: /Jellyfin/ }).getAttribute("target"), "_blank");
    assert.equal(await frame.count(), 0);
    await link.click();
    await page.waitForURL(base + path + "?workmode=1");
    const player = page.frameLocator('iframe[title="Audiobookshelf"]');
    await player.getByText("Play").click();
    const audio = player.locator("audio");
    assert.equal(await audio.evaluate(a => (a as HTMLAudioElement).paused), false);
    assert.equal(await sidebarLink.getAttribute("aria-current"), "page");
    assert.equal(await page.getByRole("link", { name: /Open Audiobookshelf/ }).getAttribute("href"), url);
    await rail.getByRole("link", { name: "Overview" }).click();
    await frame.waitFor({ state: "hidden" });
    const start = await audio.evaluate(a => (a as HTMLAudioElement).currentTime);
    await page.frame({ url })!.waitForFunction(
      time => document.querySelector("audio")!.currentTime > time + 0.1,
      start, { polling: 50, timeout: 5000 },
    );
    await page.keyboard.press("Control+Shift");
    await page.keyboard.press("k");
    await frame.waitFor();
    assert.equal(loads, 1, "Returning preserves the original player");
    await page.getByRole("button", { name: "Reload Audiobookshelf" }).click();
    await player.getByText("Play").waitFor();
    assert.equal(loads, 2);

    category = "Listen";
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base);
    const card = page.locator(".home-service-card").filter({ hasText: books.name });
    assert.equal(await card.getAttribute("href"), path);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("dialog").getByRole("link", { name: books.name }).click();
    await page.waitForURL(base + path);
    await frame.waitFor();
    const bounds = (await frame.boundingBox())!;
    const dock = (await page.locator(".st-mobile-nav").boundingBox())!;
    assert.ok(bounds.width === 390 && bounds.y + bounds.height < dock.y - 15);
  } finally {
    await page.unroute(url);
    await page.unroute("**/api/ui-config");
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
}
