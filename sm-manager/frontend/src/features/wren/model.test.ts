import { expect, test } from "bun:test";
import { monthBars, monthYear, presentKinds, purchaseLabel, readingTime, tonnes, yearBars } from "./model";

test("yearly bars stack in a fixed order and scale to the tallest year", () => {
  const bars = yearBars([
    { year: "2025", tons: { subscription: 7.37 } },
    { year: "2026", tons: { tokens: 3, subscription: 7.57, flight: 7.54, custom: 0.62 } },
  ]);
  expect(bars[1]!.segments.map((s) => s.id)).toEqual(["subscription", "flight", "tokens", "custom"]);
  expect(bars[1]!.total).toBeCloseTo(18.73);
  expect(bars[1]!.segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);
  expect(bars[0]!.segments[0]!.share).toBeCloseTo(7.37 / 18.73);
  expect(bars[0]!.description).toBe("2025: 7.37 t (Subscription 7.37 t)");
  expect(yearBars([{ year: "2022", tons: {} }])[0]!.segments).toEqual([]);
});

test("a year's months run January to December and ignore other years", () => {
  const bars = monthBars([
    { month: "2025-12", tons: { subscription: 9 } },
    { month: "2026-01", tons: { subscription: 0.6 } },
    { month: "2026-08", tons: { subscription: 0.6, flight: 4.5 } },
  ], "2026");
  expect(bars.map((b) => b.label)).toEqual(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"]);
  expect(bars[1]!.total).toBe(0);
  expect(bars[1]!.description).toBe("February 2026: 0.00 t");
  expect(bars[7]!.segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);
  expect(bars[0]!.segments[0]!.share).toBeCloseTo(0.6 / 5.1);
});

test("labels and formats", () => {
  expect(purchaseLabel(["tokens", "custom"])).toBe("Tokens + Custom period");
  expect(tonnes(0.004)).toBe("<0.01");
  expect(tonnes(41.672)).toBe("41.67");
  expect(monthYear("2022-08-01")).toBe("August 2022");
  expect(presentKinds([{ tons: { flight: 1 } }, { tons: { subscription: 1 } }]).map((k) => k.id)).toEqual(["subscription", "flight"]);
});

test("the reading time names its day", () => {
  const now = new Date(2026, 11, 7, 9, 30);
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).getTime() / 1000;
  expect(readingTime(at(7, 6), now)).toBe("today at 06:05");
  expect(readingTime(at(6, 23), now)).toBe("yesterday at 23:05");
  expect(readingTime(at(4, 6), now)).toBe("on 4 Dec at 06:05");
});
