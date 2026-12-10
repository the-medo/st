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
  const lampBulbs: ConnectedDevice[] = ["a", "b", "c"].map((id) => ({
    ...bulb,
    id,
    name: "Spot " + id,
    controls: [
      { kind: "power", key: "power", label: "Power", value: true },
      { kind: "range", key: "brightness", label: "Brightness", value: 55, min: 1, max: 100, step: 1, unit: "%" },
      ...bulb.controls,
    ],
  }));
  let order = ["a", "b", "c"];
  let arranged = false;
  const path = "**/api/device-dashboard";
  await page.route(path, (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.lampOrder) {
        order = body.lampOrder;
        arranged = true;
      }
      return route.fulfill({ json: { accepted: true } });
    }
    return route.fulfill({
      json: {
        devices: [
          { ...purifier, available: online, status: online ? "on" : "Unavailable" },
          bulb,
          washer,
          ...lampBulbs,
        ],
        floorLamp: { bulbs: order, arranged },
      },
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
    const lamp = page.getByRole("region", { name: "Living room floor lamp" });
    const top = lamp.getByRole("article", { name: "Top bulb" });
    const sendToLamp = () =>
      page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/device-dashboard"));
    const power = sendToLamp();
    await top.getByRole("switch").click();
    assert.deepEqual((await power).postDataJSON(), { device: "a", control: "power", value: false });
    await top.getByText("Power command sent.").waitFor({ state: "attached" });
    const dim = sendToLamp();
    await top.getByRole("slider", { name: "Brightness" }).press("ArrowRight");
    assert.deepEqual((await dim).postDataJSON(), { device: "a", control: "brightness", value: 56 });
    await top.getByRole("button", { name: "Adjust colour" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Choose colour…" }).click();
    await page.getByRole("dialog").locator('input[type="color"]').fill("#345678");
    const color = sendToLamp();
    await page.getByRole("dialog").getByRole("button", { name: "Apply colour" }).click();
    assert.deepEqual((await color).postDataJSON(), { device: "a", control: "color", value: "#345678" });
    await page.getByRole("dialog").getByRole("button", { name: "Close dialog" }).click();
    await lamp.getByRole("button", { name: "Arrange bulbs" }).click();
    const arrange = page.getByRole("dialog");
    await arrange.getByLabel("Top shade").selectOption("c");
    assert.equal(await arrange.getByLabel("Bottom shade").inputValue(), "a");
    await arrange.getByRole("button", { name: "Save positions" }).click();
    await arrange.waitFor({ state: "hidden" });
    await page.reload();
    const swapped = sendToLamp();
    await top.getByRole("switch").click();
    assert.deepEqual((await swapped).postDataJSON(), { device: "c", control: "power", value: false });
    online = false;
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await panel.getByText("Unavailable").waitFor();
    assert.equal(await panel.getByRole("switch", { name: "Power" }).isDisabled(), true);
  } finally {
    await page.unroute(path);
  }
}
