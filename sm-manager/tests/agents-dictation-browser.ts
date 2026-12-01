import assert from "node:assert/strict";
import type { Page } from "playwright-core";

// Inserted in the fixture transport before its demo API. Chromium supplies the
// microphone samples; this stands in for the CPU worker in the model-free CI run.
export const dictationFixture = `
if (u.pathname === "/api/voice") return Promise.resolve(Response.json({configured:false,local_model:"Fluid Speech Pro"}));
if (u.pathname === "/api/voice/local") {
  const headers = new Headers(init.headers);
  const action = headers.get("x-dictation-action");
  const sessions = window.__stDictationSessions ??= new Map();
  if (action === "start") {
    const session = crypto.randomUUID();
    sessions.set(session, 0);
    return Promise.resolve(Response.json({session}));
  }
  const key = headers.get("x-recording");
  const sequence = sessions.get(key);
  if (sequence === undefined) throw new Error("Unknown recording");
  if (action === "cancel") {
    sessions.delete(key);
    return Promise.resolve(Response.json({}));
  }
  if (String(sequence) !== headers.get("x-sequence")) throw new Error("Out of order packet");
  if (action === "finish") {
    sessions.delete(key);
    return Promise.resolve(Response.json({text:"Open the project."}));
  }
  if (action !== "audio" || !(init.body instanceof ArrayBuffer) || !init.body.byteLength || init.body.byteLength > 32000)
    throw new Error("Invalid PCM packet");
  sessions.set(key, sequence + 1);
  return Promise.resolve(Response.json({text:"Open the"}));
}
`;

export async function verifyAgentsDictation(page: Page) {
  const draft = page.locator(".composer-text:visible");
  const mic = page.getByRole("button", { name: "Dictate (hold)", exact: true });
  const result = page.locator(".voice-pill-partial:visible").filter({ hasText: "Open the" });
  await draft.fill("Existing draft");
  await mic.click();
  await result.waitFor();
  assert.equal(await draft.inputValue(), "Existing draft");
  await page.locator(".voice-pill.is-open .voice-done").click();
  await page.locator(".voice-mic-wrap[data-state=idle]:visible").first().waitFor();
  assert.equal(await draft.inputValue(), "Existing draft Open the project.");
  await mic.click();
  await result.waitFor();
  await page.getByRole("button", { name: "Cancel dictation" }).click();
  assert.equal(await draft.inputValue(), "Existing draft Open the project.");
  await draft.fill("");
}
