import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { usePoll } from "../../lib/api";
import { Notice } from "../../components/Ui";
import { ActivityMap } from "./ActivityMap";
import { TokenChart } from "./TokenChart";
import { WrenPanel } from "./WrenPanel";
import { DailyOverview } from "./DailyOverview";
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
  const grid = calendar(report, year);
  const days = grid.dates.filter((day) => day.date <= report.today);
  const period = days.slice(-range);
  const allTokens = Object.values(report.days).reduce((total, day) =>
    total + (day.codex ?? 0) + (day.claude ?? 0) + (day.antigravity ?? 0), 0);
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
          onChange={(e) => setYear(Number(e.target.value))}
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
      <div className="token-layout">
        <div className="token-main">
          <div className="token-metrics">
            <div className="token-total">
              <span>{year} total</span>
              <strong title={exact.format(yearTotal)}>
                {compact.format(yearTotal)}
              </strong>
            </div>
            <table className="token-agent-totals" aria-label={`Agent totals for ${year}`}>
              <tbody>
                {agents.map(({ id, name }) => {
                  const tokens = yearByAgent(id);
                  return (
                    <tr key={id}>
                      <th scope="row">
                        <span><i className={"token-dot " + id} />{name}</span>
                      </th>
                      <td title={exact.format(tokens)}>{compact.format(tokens)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ActivityMap year={grid} today={report.today} />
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
                    onClick={() => setRange(Number(value))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </header>
            <TokenChart days={period} />
            <div className="token-legend">
              {agents.map((a) => (
                <span key={a.id}>
                  <i className={"token-dot " + a.id} />
                  {a.name}
                </span>
              ))}
            </div>
          </section>
        </div>
        <WrenPanel total={report.updated_at === null && report.indexing ? null : allTokens} />
        <div className="token-details">
          <DailyOverview report={report} />
          <p className="token-footnote">
            Local totals include cached input and output tokens. On days with imported Codex usage, the total combines the accounts’ published figures. Other days use local Codex usage when available.
            {report.updated_at &&
              " Updated " +
                new Date(report.updated_at * 1000).toLocaleTimeString("en-GB", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: report.timezone,
                }) +
                " Paris time."}
          </p>
        </div>
      </div>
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
