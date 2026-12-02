import { expect, test } from "bun:test";
import { allTimeTokens, homeTokenSummary, type Activity } from "./calendar";

const report: Activity = {
  today: "2026-01-03", timezone: "Europe/Paris", indexing: false, updated_at: 1, errors: [],
  days: {
    "2025-01-01": { codex: 100 }, "2025-12-27": { claude: 10 },
    "2025-12-28": { codex: 8 }, "2026-01-01": { antigravity: 3, claude: 2 },
  },
};

test("home includes quiet days and counts the last week across New Year", () => {
  const { week, month, days } = homeTokenSummary(report);
  expect(days).toHaveLength(30);
  expect(days[0]!.date).toBe("2025-12-05");
  expect(days.at(-1)).toMatchObject({ date: report.today, level: 0 });
  expect(days.find(day => day.date === "2025-12-28")?.level).toBe(1);
  expect(week).toBe(13);
  expect(month).toBe(5);
  expect(allTimeTokens(report)).toBe(123);
});

test("a full 31-day month includes its first day beyond the calendar window", () => {
  const { month, days } = homeTokenSummary({ ...report, today: "2026-01-31" });
  expect(month).toBe(5);
  expect(days[0]!.date).toBe("2026-01-02");
  expect(allTimeTokens({ ...report, indexing: true, updated_at: null })).toBeNull();
});
