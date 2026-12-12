import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { ui } from "./v2-fixtures";

// A silent PCM track. Never exercise progress updates against a household account.
function silence(seconds: number) {
  const size = seconds * 8000;
  const wav = Buffer.alloc(44 + size, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(size + 36, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(size, 40);
  return wav;
}

export async function verifyAudiobookshelf(page: Page, base: string) {
  const path = "/audiobookshelf";
  const url = "https://books.example.test/audiobookshelf/";
  const books = {
    name: "Audiobookshelf",
    url: path,
    category: "Media",
    icon: "headphones",
    tone: "amber",
    description: "Listen",
  };
  const rail = page.locator(".st-sidebar");
  const sidebarLink = rail.getByRole("link", { name: /Audiobookshelf|Books/ });
  await page.goto(base + path);
  await page.getByText("Audiobookshelf is not configured on this instance.").waitFor();
  assert.equal(await sidebarLink.count(), 0);

  const saved = { seconds: 4, updated: 1, finished: false };
  const item = {
    id: "test",
    title: "Test title",
    author: "Test author",
    series: "Test series",
    narrator: "Narrator",
    duration: 80,
    added: 1,
    place: saved,
    tracks: [{ start: 0, duration: 80, file: "01" }],
    chapters: [
      { title: "Chapter one", start: 0, end: 40 },
      { title: "Chapter two", start: 40, end: 80 },
    ],
    bookmarks: [],
  };
  const track = silence(80);
  const api = "**/api/books/**";
  const writes: number[] = [];
  let offline = false;
  await page.route("**/api/ui-config", (route) =>
    route.fulfill({
      json: {
        ...ui,
        audiobookshelf_url: url,
        services: [books, { ...books, name: "Jellyfin", url: "https://video.example.test/" }],
      },
    }),
  );
  await page.route(api, (route) => {
    const req = route.request(),
      endpoint = new URL(req.url()).pathname.slice(11);
    if (endpoint === "test/audio/01") {
      const range = /^bytes=(\d+)-/.exec(req.headers().range ?? "");
      const start = Number(range?.[1] ?? 0);
      return route.fulfill({
        status: range ? 206 : 200,
        body: track.subarray(start),
        contentType: "audio/wav",
        headers: {
          "accept-ranges": "bytes",
          "content-length": String(track.length - start),
          ...(range
            ? { "content-range": "bytes " + start + "-" + (track.length - 1) + "/" + track.length }
            : {}),
        },
      });
    }
    if (endpoint === "test/cover")
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      });
    if (endpoint === "test/progress") {
      const body = req.postDataJSON();
      assert.equal(req.headers()["x-st-books"], "1");
      if (body.expected.updated !== saved.updated) return route.fulfill({ status: 409, json: saved });
      writes.push(body.seconds);
      saved.seconds = body.seconds;
      saved.updated++;
      return route.fulfill({ json: saved });
    }
    if (offline) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: endpoint === "library" ? { books: [item] } : item });
  });
  const click = (label: string) => page.getByRole("button", { name: label, exact: true }).first().click();
  try {
    await page.goto(base + "/?workmode=1");
    const map = page.getByRole("region", { name: "Media server" });
    const link = map.getByRole("link", { name: /Audiobookshelf/ });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), path + "?workmode=1");
    assert.equal(await map.getByRole("link", { name: /Jellyfin/ }).getAttribute("target"), "_blank");
    await link.click();
    await page.waitForURL(base + path + "?workmode=1");
    assert.equal(await sidebarLink.count(), 0);
    const resume = page.getByRole("button", { name: /Resume at 00:00:04/ });
    await resume.waitFor();
    saved.seconds = 45;
    saved.updated++;
    await resume.click();
    const bar = page.locator(".book-bar");
    await bar.getByText("Chapter two").waitFor();
    await rail.getByRole("link", { name: "Overview" }).click();
    await bar.getByText("00:00:46", { exact: true }).waitFor({ timeout: 5000 });
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/test/progress"), { timeout: 3000 }),
      bar.getByRole("button", { name: "Pause", exact: true }).click(),
    ]);
    assert.ok(
      writes.some((t) => t >= 45 && t < 55),
      "Rechecked the server before playback",
    );
    const last = writes.length;
    saved.seconds = 8;
    saved.updated++;
    await click("Play");
    await bar.getByText("Chapter one").waitFor();
    await bar.getByText("00:00:09", { exact: true }).waitFor({ timeout: 5000 });
    await click("Pause");
    for (let i = 0; i < 30 && writes.length === last; i++) await page.waitForTimeout(50);
    assert.ok(writes.at(-1)! >= 8 && writes.at(-1)! < 20, "A newer rewind wins");
    offline = true;
    await click("Play");
    await bar.getByText(/Couldn’t check your place/).waitFor();
    assert.equal(await bar.getByRole("button", { name: "Pause" }).count(), 0);
    offline = false;
    await click("Close player");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + path);
    await page.getByRole("button", { name: /Resume at/ }).waitFor();
    assert.equal(await page.locator(".bk-page").evaluate((el) => el.scrollWidth > el.clientWidth + 1), false);
    await click("Library");
    await page.getByText("Test title", { exact: true }).click();
    await page.getByRole("dialog").getByText("Chapter two").waitFor();
    await page.keyboard.press("Escape");
  } finally {
    await page.unroute(api);
    await page.unroute("**/api/ui-config");
    await page.setViewportSize({ width: 1440, height: 1000 });
  }
}
