import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { ConnectedDevice } from "../packages/device-dashboard";

export async function verifyDeviceDashboard(page: Page, base: string) {
  const purifier: ConnectedDevice = {
    id: "purifier",
    name: "Test purifier",
    kind: "purifier",
    status: "on",
    available: true,
    readings: [{ label: "Filter life", value: "80 %" }],
    controls: [
      { kind: "power", key: "power", label: "Power", value: true },
      { kind: "choice", key: "preset", label: "Mode", value: "auto", options: ["auto", "sleep"] },
    ],
  };
  let online = true;
  const path = "**/api/device-dashboard";
  await page.route(path, (route) => {
    if (route.request().method() === "POST") return route.fulfill({ json: { accepted: true } });
    return route.fulfill({
      json: { devices: [{ ...purifier, available: online, status: online ? "on" : "Unavailable" }] },
    });
  });
  try {
    await page.goto(base + "/device-dashboard");
    const panel = page.getByRole("article", { name: purifier.name });
    await panel.getByText("80 %").waitFor();
    const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/device-dashboard"));
    await panel.getByLabel("Mode", { exact: true }).selectOption("sleep");
    assert.deepEqual((await sent).postDataJSON(), { device: "purifier", control: "preset", value: "sleep" });
    await panel.getByText("Mode command sent.").waitFor();
    online = false;
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await panel.getByText("Unavailable").waitFor();
    assert.equal(await panel.getByRole("switch", { name: "Power" }).isDisabled(), true);
  } finally {
    await page.unroute(path);
  }
}
