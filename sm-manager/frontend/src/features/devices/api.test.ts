import { describe, expect, test } from "bun:test";
import { personalNoteHtml, warrantyDays } from "./api";

describe("device helpers", () => {
  test("personal note skips the managed details block", () => {
    expect(
      personalNoteHtml(
        "<h2>Device details</h2><ul><li>Status</li></ul><hr><h2>Notes</h2><p>Fan replaced</p>",
      ),
    ).toBe("<p>Fan replaced</p>");
    expect(personalNoteHtml("<h2>Device details</h2><p>x</p><hr><h2>Notes</h2><p></p>")).toBe("");
    expect(personalNoteHtml("<p>Only mine</p>")).toBe("<p>Only mine</p>");
    expect(personalNoteHtml("<h2>Device details</h2><p>no line</p>")).toBe("");
  });

  test("warranty days count calendar days", () => {
    const today = new Date(2026, 11, 7);
    expect(warrantyDays("2026-12-07", today)).toBe(0);
    expect(warrantyDays("2026-12-31", today)).toBe(24);
    expect(warrantyDays("2026-12-01", today)).toBe(-6);
    expect(warrantyDays(null, today)).toBeNull();
    expect(warrantyDays("soon", today)).toBeNull();
  });
});
