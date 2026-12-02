import assert from "node:assert/strict";
import { chromium } from "playwright-core";

export const propertyCSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts";
const channel = "st.faceplate.property.v1";

export async function validateProperty(html, manifest) {
  const harness = `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>*{box-sizing:border-box}body{margin:0}iframe{width:100vw;height:100dvh;border:0}</style><iframe title="Property" sandbox="allow-scripts" src="/world#map"></iframe><script>
    const frame=document.querySelector("iframe"); const settings={camera:"follow",lighting:"day"};
    function configure(){frame.contentWindow.postMessage({protocol:"${channel}",type:"context",settings,job:null},"*")}
    onmessage=e=>{ if(e.source!==frame.contentWindow||e.origin!=="null"||e.data?.protocol!=="${channel}")return;
      if(e.data.type==="camera")settings.camera=e.data.value;
      if(e.data.type==="lighting")settings.lighting=e.data.value;
      configure();
    }; frame.onload=configure;
  </script>`;
  const server = Bun.serve({hostname:"127.0.0.1", port:0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/") return new Response(harness, {headers: {"Content-Type":"text/html; charset=utf-8"}});
    if (path === "/world") return new Response(html, {headers: {"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":propertyCSP}});
    return new Response(null, {status:404});
  }});
  let browser;
  try {
    browser = await chromium.launch({executablePath: process.env.BROWSER_EXECUTABLE || undefined, args:["--enable-unsafe-swiftshader"]});
    const page = await browser.newPage({viewport:{width:800,height:480}, hasTouch:true});
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
    const origin = server.url.origin;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.protocol === "data:" || (url.origin === origin && ["/","/world"].includes(url.pathname))) return route.continue();
      errors.push("Unexpected resource " + url.pathname);
      return route.abort();
    });
    page.setDefaultTimeout(12000);
    await page.goto(server.url.href, {waitUntil:"domcontentloaded"});
    const frame = page.frameLocator('iframe[title="Property"]');
    const map = frame.getByRole("dialog", {name:"House map"});
    await map.waitFor();
    assert.equal(await map.getByRole("button", {name:/^Watch /}).count(), manifest.rooms.length, "Map does not match the property");
    for (const room of manifest.rooms) {
      // Visit through the actual map. A real WebGL frame must render in both lighting modes.
      const watch = map.getByRole("button", {name:"Watch " + room.name, exact:true});
      await map.getByRole("button", {name:"Day", exact:true}).click();
      await watch.click();
      const scene = frame.locator(".scene").filter({has:frame.locator(".scene-description")});
      await frame.locator(`.scene[data-room="${room.id}"][data-lighting="day"] .scene-description`).waitFor({state:"attached"});
      const canvas = scene.locator("canvas");
      assert.deepEqual(await canvas.boundingBox(), {x:0,y:0,width:800,height:480});
      const day = await canvas.screenshot();
      await frame.getByRole("button", {name:"Open house map"}).click();
      await map.getByRole("button", {name:"Night", exact:true}).click();
      await map.getByRole("button", {name:"Close house map"}).click();
      await frame.locator(`.scene[data-room="${room.id}"][data-lighting="night"]`).waitFor();
      const night = await canvas.screenshot();
      assert.ok(!day.equals(night), room.name + " failed the day/night render check");
      assert.deepEqual(errors, [], "Property emitted a browser error");
      await frame.getByRole("button", {name:"Open house map"}).click();
    }
  } finally { try { await browser?.close(); } finally { server.stop(true); } }
}
