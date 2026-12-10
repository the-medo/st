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
  const bulb: ConnectedDevice = {
    id: "fixture-bulb",
    name: "Test light",
    kind: "light",
    status: "on",
    available: true,
    readings: [{ label: "Scene", value: "Relax" }],
    controls: [{ kind: "color", key: "color", label: "Colour", value: null }],
  };
  const changedAt = "2025-01-03T11:00:00Z";
  const washer: ConnectedDevice = {
    id: "fixture-washer",
    name: "Test washer",
    kind: "washer",
    status: "Off",
    available: true,
    readings: [],
    controls: [],
    consumption: [{ label: "Water (unit unspecified)", value: "48", lastChanged: changedAt }],
  };
  let online = true;
  const path = "**/api/device-dashboard";
  await page.route(path, (route) => {
    if (route.request().method() === "POST") return route.fulfill({ json: { accepted: true } });
    return route.fulfill({
      json: { devices: [{ ...purifier, available: online, status: online ? "on" : "Unavailable" }, bulb, washer] },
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
    const light = page.getByRole("article", { name: bulb.name });
    await light.getByText("Relax").waitFor();
    const picker = light.locator('input[type="color"]');
    assert.equal(await picker.isVisible(), false);
    await light.getByRole("button", { name: "Choose colour…" }).click();
    await picker.fill("#624383");
    await light.getByRole("button", { name: "Discard colour edit" }).click();
    assert.equal(await picker.isVisible(), false);
    assert.equal(await light.getByRole("button", { name: "Apply colour" }).isDisabled(), true);
    await light.getByRole("button", { name: "Choose colour…" }).click();
    await picker.fill("#624383");
    const chosen = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/device-dashboard"));
    await light.getByRole("button", { name: "Apply colour" }).click();
    assert.deepEqual((await chosen).postDataJSON(), { device: bulb.id, control: "color", value: "#624383" });
    const usage = page.getByRole("region", { name: "Washer consumption sensors" });
    await usage.getByText("Water (unit unspecified)").waitFor();
    assert.equal(await usage.locator("time").getAttribute("datetime"), changedAt);
    online = false;
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await panel.getByText("Unavailable").waitFor();
    assert.equal(await panel.getByRole("switch", { name: "Power" }).isDisabled(), true);
  } finally {
    await page.unroute(path);
  }
}
