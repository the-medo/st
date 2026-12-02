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

// Do civil-date arithmetic in UTC. The server has already assigned each event to its Paris day.
export function calendar(report: Activity, year: number) {
  const offset = (asDate(`${year}-01-01`).getUTCDay() + 6) % 7;
  const dates: Day[] = [];
  const months: { label: string; week: number }[] = [];
  for (
    let time = Date.UTC(year, 0, 1);
    time < Date.UTC(year + 1, 0, 1);
    time += 86400000
  ) {
    const date = new Date(time).toISOString().slice(0, 10);
    if (date.endsWith("-01"))
      months.push({
        label: dateLabel(date, { month: "short" }),
        week: Math.floor((offset + dates.length) / 7),
      });
    dates.push({ ...empty(), ...report.days[date], date });
  }
  return {
    dates,
    offset,
    months,
    weeks: Math.ceil((dates.length + offset) / 7),
  };
}

export function calendarCells(
  dates: Day[],
  offset: number,
  mode: CalendarMode,
) {
  const cells: {
    start: string;
    end: string;
    week: number;
    weekday: number;
    counts: Counts;
  }[] = [];
  let running = empty();
  dates.forEach((day, i) => {
    const week = Math.floor((offset + i) / 7),
      weekday = (offset + i) % 7;
    running = add(running, day);
    const previous = cells.at(-1);
    if (mode === "Weekly" && previous?.week === week) {
      previous.end = day.date;
      previous.counts = add(previous.counts, day);
    } else {
      cells.push({
        start: mode === "Cumulative" ? dates[0]!.date : day.date,
        end: day.date,
        week,
        weekday,
        counts: mode === "Cumulative" ? running : day,
      });
    }
  });
  return cells;
}
