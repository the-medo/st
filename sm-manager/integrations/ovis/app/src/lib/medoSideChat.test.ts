import { expect, test } from "bun:test";
import type { MedoChat } from "../../shared/medo.ts";
import { sideChatAvailable, sideChatQuestion } from "./medoSideChat.ts";

test("/side and /btw open a side chat with the rest of the message as the question", () => {
  expect(sideChatQuestion("/btw what does this function return?")).toBe("what does this function return?");
  expect(sideChatQuestion("  /side  why\nthis way?  ")).toBe("why\nthis way?");
  expect(sideChatQuestion("/BTW")).toBe("");
  expect(sideChatQuestion("/side")).toBe("");
  // anything else still goes to the conversation
  expect(sideChatQuestion("/btwx no")).toBeNull();
  expect(sideChatQuestion("/sidebar")).toBeNull();
  expect(sideChatQuestion("please /btw later")).toBeNull();
  expect(sideChatQuestion("/review")).toBeNull();
});

test("side chats are offered for the three CLIs, never for S.T. assistant threads", () => {
  const chat = (change: Partial<MedoChat>): MedoChat => ({ id: "x", title: "t", project: "p", cwd: "/", updated: 0, archived: false, unavailable: null, folder: null, ...change });
  expect(sideChatAvailable(chat({}))).toBe(true);
  expect(sideChatAvailable(chat({ provider: "claude" }))).toBe(true);
  expect(sideChatAvailable(chat({ provider: "agy" }))).toBe(true);
  expect(sideChatAvailable(chat({ assistant: true }))).toBe(false);
  expect(sideChatAvailable(undefined)).toBe(false);
});
