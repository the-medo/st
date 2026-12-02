export const agents = [
  { id: "codex", name: "Codex" },
  { id: "claude", name: "Claude Code" },
  { id: "antigravity", name: "Antigravity" },
] as const;
export type Counts = Record<(typeof agents)[number]["id"], number>;
export type Activity = {
  days: Record<string, Partial<Counts>>;
  today: string;
  timezone: string;
  updated_at: number | null;
  indexing: boolean;
  errors: string[];
};
export type CalendarMode = "Daily" | "Weekly" | "Cumulative";
export type Day = Counts & { date: string };
export type DateRange = { start: string; end: string };
export type ActivityHover = DateRange & { source: "calendar" | "trend" | "cumulative" };
export const sum = (counts: Partial<Counts>) =>
  (counts.codex ?? 0) + (counts.claude ?? 0) + (counts.antigravity ?? 0);

export function allTimeTokens(report: Activity | null) {
  if (!report || (report.indexing && report.updated_at === null)) return null;
  return Object.values(report.days).reduce((total, day) => total + sum(day), 0);
}

export function activityThresholds(amounts: number[], scale = 1) {
  const active = amounts.filter(value => value > 0).sort((a, b) => a - b);
  return [0.25, 0.5, 0.75].map(
    q => (active[Math.floor((active.length - 1) * q)] ?? 0) * scale,
  );
}

export function activityLevel(amount: number, thresholds: number[]) {
  return amount ? 1 + thresholds.filter(t => amount > t).length : 0;
}
export const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 2,
});
export const exact = new Intl.NumberFormat("en");
export const asDate = (iso: string) => new Date(iso + "T00:00:00Z");
export const dateLabel = (
  iso: string,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" },
) => asDate(iso).toLocaleDateString("en", { ...options, timeZone: "UTC" });
const empty = (): Counts => ({ codex: 0, claude: 0, antigravity: 0 });
const add = (a: Counts, b: Counts): Counts => ({
  codex: a.codex + b.codex,
  claude: a.claude + b.claude,
  antigravity: a.antigravity + b.antigravity,
});

// The server supplies civil dates. Step in UTC so daylight-saving changes cannot skip a day.
export function daysBetween(report: Activity, first: string, last: string) {
  const dates: Day[] = [];
  const end = asDate(last).getTime();
  for (let time = asDate(first).getTime(); time <= end; time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    dates.push({ ...empty(), ...report.days[date], date });
  }
  return dates;
}

export function calendar(report: Activity, year: number) {
  const start = `${year}-01-01`;
  const offset = (asDate(start).getUTCDay() + 6) % 7;
  const dates = daysBetween(report, start, `${year}-12-31`);
  const months: { label: string; week: number }[] = [];
  dates.forEach(({ date }, index) => {
    if (date.endsWith("-01"))
      months.push({
        label: dateLabel(date, { month: "short" }),
        week: Math.floor((offset + index) / 7),
      });
  });
  return {
    dates,
    offset,
    months,
    weeks: Math.ceil((dates.length + offset) / 7),
  };
}

export function cumulativeDays(days: Day[]): Day[] {
  let totals = empty();
  return days.map((day) => {
    totals = add(totals, day);
    return { date: day.date, ...totals };
  });
}

// Keep the chosen window size while making an inspected calendar range visible.
export function trendDays(days: Day[], length: number, inspected: DateRange | null) {
  let start = Math.max(0, days.length - length);
  if (inspected && days[start] && inspected.start < days[start]!.date) {
    const end = days.findIndex(day => day.date === inspected.end);
    if (end >= 0) start = Math.max(0, end + 1 - length);
  }
  return days.slice(start, start + length);
}

export function calendarCells(
  dates: Day[],
  offset: number,
  mode: "Daily" | "Weekly",
) {
  const cells: {
    start: string;
    end: string;
    week: number;
    weekday: number;
    counts: Counts;
  }[] = [];
  dates.forEach((day, i) => {
    const week = Math.floor((offset + i) / 7),
      weekday = (offset + i) % 7;
    const previous = cells.at(-1);
    if (mode === "Weekly" && previous?.week === week) {
      previous.end = day.date;
      previous.counts = add(previous.counts, day);
    } else {
      cells.push({
        start: day.date,
        end: day.date,
        week,
        weekday,
        counts: day,
      });
    }
  });
  return cells;
}

export function homeTokenSummary(report: Activity) {
  const start = asDate(report.today);
  start.setUTCDate(start.getUTCDate() - 29);
  const days = daysBetween(report, start.toISOString().slice(0, 10), report.today);
  const firstOfMonth = report.today.slice(0, 7) + "-01";
  const month = daysBetween(report, firstOfMonth, report.today).reduce((n, d) => n + sum(d), 0);
  const week = days.slice(-7).reduce((n, d) => n + sum(d), 0);
  // Match each tile to its year's scale, including when the window crosses New Year.
  const scales = new Map<string, number[]>();
  const entries = Object.entries(report.days);
  for (const year of new Set(days.map(d => d.date.slice(0, 4)))) {
    scales.set(year, activityThresholds(entries
      .filter(([date]) => date.startsWith(year) && date <= report.today)
      .map(([, day]) => sum(day))));
  }
  return { week, month, days: days.map(day => ({
    ...day, level: activityLevel(sum(day), scales.get(day.date.slice(0, 4))!),
  })) };
}
