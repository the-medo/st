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
export const sum = (counts: Counts) =>
  counts.codex + counts.claude + counts.antigravity;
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
