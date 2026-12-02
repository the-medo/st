import { memo, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { agents, asDate, daysBetween, exact, sum, type Activity } from "./calendar";

const PAGE_SIZE = 10;
const fullDate = new Intl.DateTimeFormat("en", {
  year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});

export const DailyOverview = memo(function DailyOverview({ report }: { report: Activity }) {
  const [page, setPage] = useState(0);
  const days = useMemo(() => {
    const first = Object.keys(report.days).sort()[0];
    return first ? daysBetween(report, first, report.today).reverse() : [];
  }, [report]);
  const lastPage = Math.max(0, Math.ceil(days.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * PAGE_SIZE;
  const visibleDays = days.slice(start, start + PAGE_SIZE);
  return (
    <section className="token-card token-table" aria-labelledby="token-overview-title">
      <header>
        <h2 id="token-overview-title">Daily overview</h2>
        <span className="token-table-period">{days.length === 1 ? "1 day" : `${days.length} days`}</span>
      </header>
      <div className="token-table-scroll" tabIndex={0} role="group" aria-label="Daily token totals">
        <table>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {agents.map((a) => <th scope="col" key={a.id}>{a.name}</th>)}
              <th scope="col">Total</th>
            </tr>
          </thead>
          <tbody>
            {visibleDays.map((day) => (
              <tr key={day.date}>
                <th scope="row">
                  <time dateTime={day.date}>{fullDate.format(asDate(day.date))}</time>
                  {day.date === report.today && <small>Today so far</small>}
                </th>
                {agents.map((a) => <td key={a.id}>{exact.format(day[a.id])}</td>)}
                <td>{exact.format(sum(day))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lastPage > 0 && (
        <footer>
          <span aria-live="polite">{start + 1}–{start + visibleDays.length} of {days.length} days</span>
          <div>
            <button type="button" aria-label="Newer days" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>
              <ChevronLeft size={16} />
            </button>
            <button type="button" aria-label="Older days" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>
              <ChevronRight size={16} />
            </button>
          </div>
        </footer>
      )}
    </section>
  );
});
