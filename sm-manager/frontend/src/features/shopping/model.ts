import { asDate, dateLabel } from "../token-activity/calendar";

export type Category = { id: string; name: string };
export type Rule = { contains: string; categoryId: string };
export type Categories = {
  categories: Category[];
  rules: Rule[];
  version: number;
};
export type Line = {
  key: string;
  name: string;
  qty: number;
  unit: string;
  amount: number;
  categoryId?: string;
  image?: string;
  package?: string;
  packs?: number;
};
export type Receipt = {
  id: string;
  date: string;
  merchant: string;
  total: number;
  lines: Line[];
  charges: Record<string, number>;
};
export type Status = { running: boolean; message: string };
export type Report = Categories & {
  receipts: Receipt[];
  years: string[];
  today: string;
  year: string;
  token: string;
  sync: Status;
  lastSync: string | null;
};
export type Item = {
  key: string;
  name: string;
  category: string;
  unit: string;
  qty: number;
  amount: number;
  image?: string;
  history: { receipt: Receipt; qty: number; amount: number }[];
};
export type Grain = "Day" | "Week" | "Month";
export type Point = { date: string; value: number; purchases: number };
export const day = 86400000;
export const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const number = (n: number, precision = 2) =>
  n.toLocaleString("cs-CZ", { maximumFractionDigits: precision });
export const money = (minor: number, precision = 2) =>
  number(minor / 100, precision) + " Kč";
export const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const sum = <T>(rows: T[], value: (row: T) => number) =>
  rows.reduce((v, r) => v + value(r), 0);
export const itemKey = (line: Line) => JSON.stringify([line.key, line.unit]);
export function classify(report: Report) {
  const rules = report.rules.map((r) => ({ ...r, contains: fold(r.contains) }));
  const names = new Map(report.categories.map((c) => [c.id, c.name]));
  const cache = new Map<string, string>();
  return (line: Line) => {
    const key = JSON.stringify([line.name, line.categoryId]);
    let category = cache.get(key);
    if (!category) {
      const name = fold(line.name);
      const assigned = line.categoryId;
      const id =
        assigned && assigned !== "other" && names.has(assigned)
          ? assigned
          : (rules.find((r) => name.includes(r.contains))?.categoryId ??
            "other");
      category = names.get(id) ?? names.get("other") ?? "Uncategorized";
      cache.set(key, category);
    }
    return category;
  };
}
export function summarize(
  receipts: Receipt[],
  classifyLine: (line: Line) => string,
  category: string,
) {
  const products = new Map<string, Item>(),
    categories = new Map<string, number>(),
    merchants = new Map<string, number>();
  const orders: { receipt: Receipt; spend: number }[] = [];
  for (const receipt of receipts) {
    const lines = receipt.lines.filter(
      (l) => !category || classifyLine(l) === category,
    );
    if (category && !lines.length) continue;
    const spend = category ? sum(lines, (l) => l.amount) : receipt.total;
    orders.push({ receipt, spend });
    merchants.set(
      receipt.merchant,
      (merchants.get(receipt.merchant) ?? 0) + spend,
    );
    for (const l of lines) {
      const group = classifyLine(l),
        key = itemKey(l);
      categories.set(group, (categories.get(group) ?? 0) + l.amount);
      const product = products.get(key) ?? {
        key,
        name: l.name,
        category: group,
        unit: l.unit,
        qty: 0,
        amount: 0,
        image: l.image,
        history: [],
      };
      product.qty += l.qty;
      product.amount += l.amount;
      product.image ||= l.image;
      const last = product.history.at(-1);
      if (last?.receipt.id === receipt.id) {
        last.qty += l.qty;
        last.amount += l.amount;
      } else product.history.push({ receipt, qty: l.qty, amount: l.amount });
      products.set(key, product);
    }
  }
  return {
    orders,
    items: [...products.values()],
    categories,
    merchants,
    total: sum(orders, (r) => r.spend),
  };
}
export type Summary = ReturnType<typeof summarize>;
export function bounds(year: string, month: string, today: string) {
  const start = month ? month + "-01" : year + "-01-01";
  const end = month
    ? iso(Date.UTC(+year, +month.slice(5), 0))
    : year + "-12-31";
  return { start, end: end > today ? today : end };
}
export function trend(
  orders: Summary["orders"],
  start: string,
  end: string,
  grain: Grain,
): Point[] {
  const group = (date: string) => {
    if (grain === "Month") return date.slice(0, 7) + "-01";
    if (grain === "Day") return date;
    const d = asDate(date);
    return iso(d.getTime() - ((d.getUTCDay() + 6) % 7) * day);
  };
  const points = new Map<string, Point>();
  for (let t = +asDate(start); t <= +asDate(end); t += day) {
    const date = group(iso(t));
    if (!points.has(date)) points.set(date, { date, value: 0, purchases: 0 });
  }
  for (const { receipt, spend } of orders) {
    const point = points.get(group(receipt.date));
    if (point) {
      point.value += spend;
      point.purchases += 1;
    }
  }
  return [...points.values()];
}
export const monthLabel = (month: string) =>
  dateLabel(month + "-01", { month: "long", year: "numeric" });

export function previousPeriod(year: string, month: string, today: string) {
  const { start, end } = bounds(year, month, today);
  const oldStart = month
    ? iso(Date.UTC(+year, Number(month.slice(5)) - 2, 1))
    : +year - 1 + "-01-01";
  const oldYear = oldStart.slice(0, 4),
    oldMonth = month ? oldStart.slice(0, 7) : "";
  const full = bounds(oldYear, oldMonth, "9999-12-31").end;
  const fullCurrent = bounds(year, month, "9999-12-31").end;
  const elapsed = +asDate(end) - +asDate(start);
  const oldEnd =
    end === fullCurrent
      ? full
      : iso(Math.min(+asDate(full), +asDate(oldStart) + elapsed));
  return {
    start: oldStart,
    end: oldEnd,
    label: oldMonth ? monthLabel(oldMonth) : oldYear,
  };
}
