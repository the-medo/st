import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import type { ConnectedDevice } from "../packages/device-dashboard";

async function verifyTouchDimmer(page: Page, dimmerCommands: number[]) {
  const lamp = page.getByRole("region", { name: "Living room floor lamp" });
  const shade = lamp.getByRole("switch", { name: "Top shade" });
  const top = lamp.getByRole("article", { name: "Top bulb" });
  const slider = top.getByRole("slider", { name: "Brightness" });
  await shade.tap();
  await lamp.getByRole("switch", { name: "Top shade", checked: false }).waitFor();
  assert.equal(await slider.inputValue(), "55");
  assert.deepEqual(
    await shade.evaluate((el) => [
      getComputedStyle(el).backgroundColor,
      getComputedStyle(el).getPropertyValue("-webkit-tap-highlight-color"),
      getComputedStyle(el).outlineStyle,
      getComputedStyle(el, "::before").opacity,
    ]),
    ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "none", "0"],
  );

  await slider.scrollIntoViewIfNeeded();
  const track = (await slider.boundingBox())!;
  const y = track.y + track.height / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: track.x + track.width * 0.55, y }],
    });
    for (const fraction of [0.4, 0.25, 0.1, 0]) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: track.x + 1 + (track.width - 2) * fraction, y }],
      });
    }
    assert.deepEqual(dimmerCommands, []);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await top.getByText("Brightness command sent.").waitFor({ state: "attached" });
    await top.getByText("0%", { exact: true }).waitFor();
    await page.touchscreen.tap(track.x + track.width - 1, y);
    await lamp.getByRole("switch", { name: "Top shade", checked: true }).waitFor();
    assert.equal(await slider.inputValue(), "100");
    assert.deepEqual(dimmerCommands, [0, 100]);
  } finally {
    await cdp.detach();
  }
}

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
      { kind: "range", key: "brightness", label: "Brightness", value: 55, min: 0, max: 100, step: 1, unit: "%" },
      {
        kind: "range",
        key: "temperature",
        label: "White temperature",
        value: null,
        min: 2200,
        max: 6500,
        step: 1,
        unit: "K",
      },
      ...bulb.controls.map((c) => ({ ...c })),
    ],
  }));
  const dimmerCommands: number[] = [];
  let order = ["a", "b", "c"];
  let arranged = false;
  const colourResponse = Promise.withResolvers<void>();
  let rejectColour = false;
  const path = "**/api/device-dashboard";
  await page.route(path, async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.lampOrder) {
        order = body.lampOrder;
        arranged = true;
      }
      const target = lampBulbs.find((d) => d.id === body.device);
      if (target && body.control === "brightness") {
        const level = target.controls.find((c) => c.kind === "range" && c.key === "brightness");
        const power = target.controls.find((c) => c.kind === "power");
        if (level && power) {
          level.value = body.value;
          power.value = body.value > 0;
          target.status = power.value ? "on" : "off";
          dimmerCommands.push(body.value);
        }
      }
      if (target && body.control === "temperature") {
        const temperature = target.controls.find((c) => c.kind === "range" && c.key === "temperature");
        if (temperature) temperature.value = body.value;
        target.displayColor = "#ffae6f";
      }
      if (body.control === "power") {
        const power = target?.controls.find((c) => c.kind === "power");
        if (target && power) {
          target.status = body.value ? "on" : "off";
          power.value = body.value;
        }
      }
      if (body.control === "color" && lampBulbs.some((d) => d.id === body.device)) {
        await colourResponse.promise;
        if (rejectColour) return route.fulfill({ status: 502, json: { error: "Colour command failed." } });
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
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
      await verifyTouchDimmer(page, dimmerCommands);
      return;
    }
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
    const topShade = lamp.getByRole("switch", { name: "Top shade" });
    const beams = lamp.locator(".dd-light-beam");
    await lamp.getByRole("switch", { name: "Top shade", checked: false }).waitFor();
    assert.equal(await top.getAttribute("data-lit"), "false");
    assert.equal(await top.locator(".dd-lamp-mode").count(), 0);
    assert.equal(await beams.count(), 2);
    const turnOn = sendToLamp();
    await topShade.press("Space");
    assert.deepEqual((await turnOn).postDataJSON(), { device: "a", control: "power", value: true });
    await lamp.getByRole("switch", { name: "Top shade", checked: true }).waitFor();
    assert.equal(await beams.count(), 3);
    assert.equal(await top.getAttribute("data-lit"), "true");
    assert.equal(await top.locator(".dd-lamp-mode").textContent(), "Relax");
    assert.equal(await top.getByRole("switch").getAttribute("aria-checked"), "true");
    const slider = top.getByRole("slider", { name: "Brightness" });
    assert.equal(await slider.inputValue(), "55");
    const dim = sendToLamp();
    await slider.press("ArrowRight");
    assert.deepEqual((await dim).postDataJSON(), { device: "a", control: "brightness", value: 56 });
    await top.getByText("56%", { exact: true }).waitFor();
    await slider.scrollIntoViewIfNeeded();
    const track = (await slider.boundingBox())!;
    const startX = track.x + track.width * 0.56;
    const y = track.y + track.height / 2;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(track.x + 1, y, { steps: 10 });
    assert.deepEqual(dimmerCommands, [56]);
    await page.mouse.up();
    await lamp.getByRole("switch", { name: "Top shade", checked: false }).waitFor();
    assert.equal(await slider.inputValue(), "0");
    await page.mouse.click(track.x + track.width - 1, y);
    await lamp.getByRole("switch", { name: "Top shade", checked: true }).waitFor();
    await top.getByText("100%", { exact: true }).waitFor();
    assert.deepEqual(dimmerCommands, [56, 0, 100]);
    const directPicker = top.getByLabel("Top bulb colour");
    const swatch = top.locator(".dd-colour-swatch span");
    await swatch.locator("svg").waitFor();
    assert.equal(await swatch.evaluate((el) => getComputedStyle(el).backgroundImage), "none");
    const color = sendToLamp();
    await directPicker.fill("#345678");
    assert.deepEqual((await color).postDataJSON(), { device: "a", control: "color", value: "#345678" });
    // The request is still in flight, then the bulb continues reporting only its scene.
    await top.getByTitle("Selected #345678").waitFor();
    assert.equal(await swatch.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(52, 86, 120)");
    colourResponse.resolve();
    await top.getByTitle("Last colour #345678").waitFor();
    assert.equal(await top.locator(".dd-lamp-mode").textContent(), "Relax");
    rejectColour = true;
    await directPicker.fill("#aaa777");
    await lamp.getByRole("alert").filter({ hasText: "Colour command failed." }).waitFor();
    await top.getByTitle("Last colour #345678").waitFor();
    rejectColour = false;
    await topShade.click();
    await lamp.getByRole("switch", { name: "Top shade", checked: false }).waitFor();
    await page.reload();
    await top.getByTitle("Last colour #345678").waitFor();
    assert.equal(await top.getAttribute("data-lit"), "false");
    assert.equal(await slider.inputValue(), "100");
    assert.equal(await swatch.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(52, 86, 120)");
    await lamp.getByRole("article", { name: "Middle bulb" }).getByTitle("Choose colour").waitFor();
    // A subsequently reported colour takes precedence over the remembered picker value.
    lampBulbs[0]!.displayColor = "#1f7543";
    lampBulbs[0]!.readings = [];
    await topShade.click();
    await top.getByTitle("#1f7543").waitFor();
    assert.equal(await swatch.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(31, 117, 67)");
    assert.equal(await top.locator(".dd-lamp-mode").count(), 0);
    assert.equal(await page.getByRole("dialog").count(), 0);
    const reset = sendToLamp();
    await top.getByRole("button", { name: "Warm white", exact: true }).click();
    assert.deepEqual((await reset).postDataJSON(), { device: "a", control: "temperature", value: 2700 });
    await top.getByText("2700 K").waitFor();
    await top.getByTitle("#ffae6f").waitFor();
    assert.equal(await slider.inputValue(), "100");
    await top.getByRole("button", { name: "Adjust white temperature" }).click();
    await page.getByRole("dialog").getByRole("slider", { name: "White temperature" }).waitFor();
    await page.getByRole("dialog").getByRole("button", { name: "Close dialog" }).click();
    await lamp.getByRole("button", { name: "Arrange bulbs" }).click();
    const arrange = page.getByRole("dialog");
    await arrange.getByLabel("Top shade").selectOption("c");
    assert.equal(await arrange.getByLabel("Bottom shade").inputValue(), "a");
    await arrange.getByRole("button", { name: "Save positions" }).click();
    await arrange.waitFor({ state: "hidden" });
    await page.reload();
    const swapped = sendToLamp();
    await lamp.getByRole("article", { name: "Bottom bulb" }).getByTitle("#ffae6f").waitFor();
    await top.getByTitle("Choose colour").waitFor();
    await topShade.click();
    assert.deepEqual((await swapped).postDataJSON(), { device: "c", control: "power", value: false });
    await lamp.getByRole("switch", { name: "Top shade", checked: false }).waitFor();
    assert.equal(await beams.count(), 2);
    lampBulbs[1]!.available = false;
    online = false;
    await page.getByRole("button", { name: "Refresh devices" }).click();
    await panel.getByText("Unavailable").waitFor();
    assert.equal(await lamp.getByRole("switch", { name: "Middle shade" }).isDisabled(), true);
    assert.equal(await beams.count(), 1);
    assert.equal(await panel.getByRole("switch", { name: "Power" }).isDisabled(), true);
  } finally {
    colourResponse.resolve();
    await page.unroute(path);
  }
}
