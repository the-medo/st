import { memo } from "react";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router";
import { Notice } from "../../components/Ui";
import { withWorkmode } from "../../lib/workmode";
import {
  agents, allTimeTokens, asDate, compact, dateLabel, exact, homeTokenSummary, sum, type Activity,
} from "./calendar";
import { useTokenActivity } from "./useTokenActivity";
import { WrenPanel } from "./WrenPanel";
import "./activity-levels.css";

function Summary({ report, total }: { report: Activity; total: number }) {
  const { week, month, days } = homeTokenSummary(report);
  const first = days[0]!.date;
  return <>
    <dl className="home-token-numbers">
      {([["All time", total], ["Last 7 days", week], ["This month", month]] as const).map(([label, value]) =>
        <div key={label}><dt>{label}</dt><dd title={exact.format(value)}>{compact.format(value)}</dd></div>
      )}
    </dl>
    <div className="home-token-calendar">
      <div className="home-token-caption">Last 30 days
        <small>{dateLabel(first)} – {dateLabel(report.today)}</small>
      </div>
      <div className="home-token-days" aria-hidden="true">
        {["M", "T", "W", "T", "F", "S", "S"].map((label, index) => <small key={index}>{label}</small>)}
        {days.map((day, index) => <i key={day.date} data-level={day.level}
          style={index === 0 ? { gridColumnStart: (asDate(first).getUTCDay() + 6) % 7 + 1 } : undefined}
          title={[`${dateLabel(day.date)} · ${exact.format(sum(day))} tokens`,
            ...agents.filter(a => day[a.id] > 0).map(a => `${a.name} · ${exact.format(day[a.id])}`)].join("\n")} />)}
      </div>
    </div>
  </>;
}

export const HomeTokenActivity = memo(function HomeTokenActivity({ workmode }: { workmode: boolean }) {
  const { data, error, refresh } = useTokenActivity();
  const total = allTimeTokens(data);
  return <div className="home-activity">
    <section className="home-token-summary" aria-labelledby="home-token-title">
      <Link to={withWorkmode("/agents/token-activity", workmode)} aria-labelledby="home-token-title">
        <h2 id="home-token-title">Token activity <ArrowUpRight size={17} aria-hidden="true" /></h2>
        {data && total !== null ? <Summary report={data} total={total} /> :
          !error && <p>{data?.indexing ? "Importing saved sessions…" : "Loading token activity…"}</p>}
      </Link>
      {error && <Notice retry={refresh}>Token activity could not be refreshed.</Notice>}
      {!!data?.errors.length && <p>Showing saved usage.</p>}
    </section>
    <WrenPanel total={total} />
  </div>;
});
