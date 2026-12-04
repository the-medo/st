import { expect, test } from "bun:test";
import {
  bounds,
  previousPeriod,
  classify,
  summarize,
  trend,
  type Report,
  type Receipt,
} from "./model";

test("name rules aggregate matching lines while whole receipts include fees", () => {
  const milk = { key: "milk", name: "Mléko", unit: "L", qty: 2, amount: 6000 };
  const receipt: Receipt = {
    id: "1",
    date: "2025-03-30",
    merchant: "Rohlík",
    total: 17500,
    charges: { delivery: 1500 },
    lines: [
      milk,
      { ...milk, qty: 1, amount: 3000 },
      { ...milk, key: "box", name: "Box", qty: 1, unit: "pc", amount: 7000 },
    ],
  };
  const group = classify({
    rules: [{ contains: "mleko", categoryId: "dairy" }],
    categories: [
      { id: "dairy", name: "Dairy" },
      { id: "baby", name: "Baby" },
      { id: "other", name: "Other" },
    ],
  } as Report);
  expect(group({ ...milk, categoryId: "baby" })).toBe("Baby");
  expect(summarize([receipt], group, "").total).toBe(17500);
  const dairy = summarize([receipt], group, "Dairy");
  expect(dairy.total).toBe(9000);
  expect(dairy.items[0]?.qty).toBe(3);
  expect(dairy.items[0]?.history.length).toBe(1);
  const points = trend(dairy.orders, "2025-03-29", "2025-03-31", "Day");
  expect(points.map((r) => r.value)).toEqual([0, 9000, 0]);
  expect(points.map((r) => r.purchases)).toEqual([0, 1, 0]);
  expect(bounds("2024", "2024-02", "2026-01-01").end).toBe("2024-02-29");
});

test("period comparisons cover a full previous month or the same elapsed days", () => {
  expect(previousPeriod("2024", "2024-03", "2026-03-01")).toEqual({
    start: "2024-02-01",
    end: "2024-02-29",
    label: "February 2024",
  });
  expect(previousPeriod("2026", "2026-01", "2026-01-03").end).toBe(
    "2025-12-03",
  );
});
