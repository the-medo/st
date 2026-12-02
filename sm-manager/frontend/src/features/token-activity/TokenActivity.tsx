import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { usePoll } from "../../lib/api";
import { Notice } from "../../components/Ui";
import { ActivityMap } from "./ActivityMap";
import { DailyChart } from "./DailyChart";
import {
  agents,
  calendar,
  compact,
  dateLabel,
  exact,
  sum,
  type Activity,
} from "./calendar";
import "./token-activity.css";

function History({ report }: { report: Activity }) {
  const thisYear = Number(report.today.slice(0, 4));
  const [pickedYear, setYear] = useState<number | null>(null);
  const year = pickedYear ?? thisYear;
  const years = [
    ...new Set([
      thisYear,
      ...Object.keys(report.days).map((day) => Number(day.slice(0, 4))),
    ]),
  ].sort((a, b) => b - a);
  const [range, setRange] = useState(30);
  const [page, setPage] = useState(0);
  const grid = calendar(report, year);
  const days = grid.dates.filter((day) => day.date <= report.today);
  const period = days.slice(-range);
  const latestFirst = [...period].reverse();
  const pageSize = 10;
  const last = Math.max(0, Math.ceil(period.length / pageSize) - 1);
  const currentPage = Math.min(page, last);
  const table = latestFirst.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const yearTotal = days.reduce((total, day) => total + sum(day), 0);
  const yearByAgent = (id: (typeof agents)[number]["id"]) =>
    days.reduce((total, day) => total + day[id], 0);
  return (
    <>
      <header className="token-page-heading">
        <div>
          <h1>Token activity</h1>
          <p>
            All projects <span>·</span> {report.timezone}
          </p>
        </div>
        <select
          aria-label="Activity year"
          value={year}
          onChange={(e) => {
            setYear(Number(e.target.value));
            setPage(0);
          }}
        >
          {years.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </header>
      {report.errors.length > 0 && (
        <Notice>
          Some history could not be refreshed ({report.errors.join(", ")}).
          Showing saved usage.
        </Notice>
      )}
      {!report.updated_at && report.indexing && (
        <Notice>Importing saved sessions…</Notice>
      )}
      {report.updated_at && !Object.keys(report.days).length && (
        <Notice>No recorded token activity yet.</Notice>
      )}
      <div className="token-metrics">
        <div className="token-metric token-total">
          <span>{year} total</span>
          <strong title={exact.format(yearTotal)}>
            {compact.format(yearTotal)}
          </strong>
        </div>
        {agents.map((a) => (
          <div key={a.id} className="token-metric">
            <span>
              <i className={"token-dot " + a.id} />
              {a.name}
            </span>
            <strong title={exact.format(yearByAgent(a.id))}>
              {compact.format(yearByAgent(a.id))}
            </strong>
          </div>
        ))}
      </div>
      <ActivityMap key={year} year={grid} today={report.today} />
      <section className="token-card" aria-label="Daily trend">
        <header>
          <div>
            <h2>Daily trend</h2>
            <p>
              {dateLabel(period[0]!.date)} – {dateLabel(period.at(-1)!.date)} ·
              tokens
            </p>
          </div>
          <div
            className="token-switch"
            aria-label="Daily history range"
            role="group"
          >
            {[
              [7, "7D"],
              [30, "30D"],
              [90, "90D"],
              [366, "Year"],
            ].map(([value, label]) => (
              <button
                key={value}
                aria-pressed={range === value}
                onClick={() => {
                  setRange(Number(value));
                  setPage(0);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </header>
        <DailyChart days={period} />
        <div className="token-legend">
          {agents.map((a) => (
            <span key={a.id}>
              <i className={"token-dot " + a.id} />
              {a.name}
            </span>
          ))}
        </div>
      </section>
      <section className="token-card token-table" aria-label="Daily overview">
        <header>
          <h2>Daily overview</h2>
          <span className="token-table-period">{period.length} days</span>
        </header>
        <div className="token-table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Day</th>
                {agents.map((a) => (
                  <th scope="col" key={a.id}>
                    {a.name}
                  </th>
                ))}
                <th scope="col">Total</th>
              </tr>
            </thead>
            <tbody>
              {table.map((day) => (
                <tr key={day.date}>
                  <th scope="row">
                    <time dateTime={day.date}>{dateLabel(day.date)}</time>
                    {day.date === report.today && <small>Today so far</small>}
                  </th>
                  {agents.map((a) => (
                    <td key={a.id}>{exact.format(day[a.id])}</td>
                  ))}
                  <td>{exact.format(sum(day))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {last > 0 && (
          <footer>
            <span>
              {currentPage * pageSize + 1}–
              {Math.min((currentPage + 1) * pageSize, period.length)} of{" "}
              {period.length} days
            </span>
            <div>
              <button
                aria-label="Newer days"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                aria-label="Older days"
                disabled={currentPage >= last}
                onClick={() => setPage(currentPage + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </footer>
        )}
      </section>
      <p className="token-footnote">
        Local totals include cached input and output tokens. Days without a local Codex reading use the date and token total from your Codex account.
        {report.updated_at &&
          " Updated " +
            new Date(report.updated_at * 1000).toLocaleTimeString("en-GB", {
              hour: "2-digit",
              minute: "2-digit",
              timeZone: report.timezone,
            }) +
            " Paris time."}
      </p>
    </>
  );
}

export default function TokenActivity({ returnTo }: { returnTo: string }) {
  const { data, error, refresh } = usePoll<Activity>(
    "/api/agent-token-activity",
    60 * 60 * 1000,
    true,
    "when-stale",
  );
  // On first install the initial response can arrive while the backfill is running.
  useEffect(() => {
    if (!data?.indexing || data.updated_at !== null) return;
    const timer = setTimeout(refresh, 5000);
    return () => clearTimeout(timer);
  }, [data, refresh]);
  return (
    <article className="token-page">
      <Link to={returnTo} className="token-back">
        <ArrowLeft size={15} /> Conversations
      </Link>
      {error && <Notice retry={refresh}>{error}</Notice>}
      {data ? (
        <History report={data} />
      ) : (
        !error && <Notice>Loading token activity…</Notice>
      )}
    </article>
  );
}
