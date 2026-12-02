import { useCallback, useState } from "react";
import { Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { useTokenActivity } from "./useTokenActivity";
import { Notice } from "../../components/Ui";
import { ActivityMap } from "./ActivityMap";
import { TokenChart } from "./TokenChart";
import { WrenPanel } from "./WrenPanel";
import { DailyOverview } from "./DailyOverview";
import {
  agents,
  allTimeTokens,
  calendar,
  compact,
  dateLabel,
  exact,
  sum,
  trendDays,
  type Activity,
  type ActivityHover,
  type DateRange,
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
  const [inspection, setInspection] = useState<{
    hover: ActivityHover;
    window: DateRange | null;
  } | null>(null);
  const hover = inspection?.hover ?? null;
  const inspect = useCallback((source: ActivityHover["source"], dates: DateRange | null) => {
    setInspection(current => dates ? {
      hover: { ...dates, source },
      // Keep a calendar preview steady if the user starts inspecting its chart.
      window: source === "trend" ? current?.window ?? null : dates,
    } : current?.hover.source === source ? null : current);
  }, []);
  const grid = calendar(report, year);
  const days = grid.dates.filter((day) => day.date <= report.today);
  const period = trendDays(days, range, inspection?.window ?? null);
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
          onChange={(e) => { setInspection(null); setYear(Number(e.target.value)); }}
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
          <ActivityMap year={grid} today={report.today} hover={hover}
            onInspect={inspect} onModeChange={() => setInspection(null)} />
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
                    onClick={() => { setInspection(null); setRange(Number(value)); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </header>
            <TokenChart key={`${year}-${range}`} days={period} highlight={hover?.source !== "trend" ? hover : null}
              onInspect={dates => inspect("trend", dates)} />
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
        <WrenPanel total={allTimeTokens(report)} />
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
  const { data, error, refresh } = useTokenActivity();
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
