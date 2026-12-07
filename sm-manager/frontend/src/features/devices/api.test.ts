import { describe, expect, test } from "bun:test";
import {
  PAGE_SIZE,
  UNCATEGORIZED,
  personalNoteHtml,
  sections,
  thumbnailSrc,
  visibleCount,
  warrantyDays,
  type Device,
} from "./api";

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

  test("sections put Uncategorized last and active devices first", () => {
    const device = (id: number, name: string, category: string | null, status = "owned") =>
      ({ id, name, category, status }) as Device;
    const result = sections([
      device(1, "Pedal", "Music", "sold"),
      device(2, "Amp", "Music"),
      device(3, "Lamp", null),
      device(4, "Router", "Network"),
      device(5, "Bass", "music"),
    ]);
    expect(result.map((s) => s.name)).toEqual(["Music", "music", "Network", UNCATEGORIZED]);
    expect(result[0]!.devices.map((d) => d.name)).toEqual(["Amp", "Pedal"]);
  });

  test("pagination always shows the open device", () => {
    expect(visibleCount(27, 1, -1)).toBe(PAGE_SIZE);
    expect(visibleCount(27, 2, -1)).toBe(27);
    expect(visibleCount(27, 1, 24)).toBe(25);
    expect(visibleCount(5, 1, -1)).toBe(5);
  });

  test("thumbnails only load from S.T.", () => {
    expect(thumbnailSrc("/notes/api/attachments/0b8e-41")).toBe("/notes/api/attachments/0b8e-41");
    expect(thumbnailSrc("https://example.com/x.png")).toBeNull();
    expect(thumbnailSrc("/notes/api/attachments/../x")).toBeNull();
    expect(thumbnailSrc(null)).toBeNull();
  });
});
