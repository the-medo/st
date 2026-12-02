import { memo } from "react";
import { agents, asDate, daysBetween, exact, sum, type Activity } from "./calendar";

const fullDate = new Intl.DateTimeFormat("en", {
  year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
});

export const DailyOverview = memo(function DailyOverview({ report }: { report: Activity }) {
  const first = Object.keys(report.days).sort()[0];
  const days = first ? daysBetween(report, first, report.today).reverse() : [];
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
            {days.map((day) => (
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
    </section>
  );
});
