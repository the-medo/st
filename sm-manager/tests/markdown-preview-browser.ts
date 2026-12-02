import assert from "node:assert/strict";
import type { Browser } from "playwright-core";

export async function verifyMarkdownPreview(browser: Browser, origin: string) {
  const page = await browser.newPage();
  const limit = 1024 * 1024;
  const heading = "\n\n## Last heading\n";
  const paragraph = "An ordinary Markdown paragraph with **emphasis**. ".repeat(20) + "\n\n";
  let body: Buffer;
  try {
    await page.route("**/agents/api/health?*", (route) =>
      route.fulfill({ json: { ok: true, auth: { required: false, authenticated: true } } }));
    await page.route("**/agents/api/fs/stat?*", (route) => {
      const path = new URL(route.request().url()).searchParams.get("path");
      return route.fulfill({ json: { path, name: "notes.md", size: body.length, kind: "text", mime: "text/markdown" } });
    });
    await page.route("**/agents/api/fs/file?*", (route) => {
      assert.equal(route.request().headers().range, `bytes=0-${limit - 1}`);
      const prefix = body.subarray(0, limit);
      return route.fulfill({ status: 206, contentType: "text/markdown",
        headers: { "content-range": `bytes 0-${prefix.length - 1}/${body.length}` }, body: prefix });
    });
    for (const size of [12 * 1024, limit, limit + 1]) {
      const length = Math.min(size, limit) - heading.length;
      body = Buffer.from(paragraph.repeat(Math.floor(length / paragraph.length))
        + "x".repeat(length % paragraph.length) + heading + (size > limit ? "x" : ""));
      await page.goto(`${origin}/agents?read=/test/${size}/notes.md`);
      const preview = page.locator('.file-viewer-markdown[data-drawn="complete"]');
      await preview.locator(".markdown-h2", { hasText: "Last heading" }).waitFor();
      const notice = page.locator(".file-viewer-notice");
      if (size > limit) {
        assert.equal(await notice.getAttribute("title"), "Showing the first 1 MB.");
        assert.equal(await notice.locator("span").first().innerText(), "1 MB");
      } else assert.equal(await notice.count(), 0);
    }
    console.log("Markdown preview passed at 12 KB, exactly 1 MB and one byte over.");
  } finally {
    await page.close();
  }
}
