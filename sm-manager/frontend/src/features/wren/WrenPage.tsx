import "./wren-page.css";
import { useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import wrenLogo from "../../assets/wren.svg";
import { usePoll } from "../../lib/api";
import { isWorkmode, withWorkmode } from "../../lib/workmode";
import { Notice } from "../../components/Ui";
import { allTimeTokens, compact, dateLabel } from "../token-activity/calendar";
import { useTokenActivity } from "../token-activity/useTokenActivity";
import { WrenBalance } from "../token-activity/WrenBalance";
import { useWrenOffsets, WrenOffsetAction } from "../token-activity/WrenPanel";
import {
  approx, kind, monthBars, monthYear, presentKinds, purchaseLabel, readingTime, tonnes, usd, yearBars, type Bar, type WrenHistory,
} from "./model";

const WREN = "https://www.wren.co";
const SHOWN_PURCHASES = 8;
const BAR_HEIGHT = 170;
type Connected = Extract<WrenHistory, { connected: true }>;

function External({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return <a className={className} href={href} target="_blank" rel="noopener noreferrer">
    {children}<ArrowUpRight size={14} aria-hidden="true" />
  </a>;
}

function TokenGoal({ onRecorded }: { onRecorded: () => void }) {
  const { data, error, refresh } = useWrenOffsets();
  const activity = useTokenActivity();
  const total = allTimeTokens(activity.data);
  const paid = data?.history.length ?? 0;
  return <aside className="wren-panel wren-page-goal" aria-label="Token goal">
    <h2>Token goal</h2>
    {error && <p role="alert">{error}</p>}
    {data ? <>
      <WrenBalance total={total} paid={paid} tokensPerTonne={data.tokensPerTonne} />
      <WrenOffsetAction data={data} refresh={refresh} onRecorded={onRecorded} />
      <p className="wren-policy">
        {paid} t offset for {total === null ? "…" : compact.format(total)} tokens · 1 t per {compact.format(data.tokensPerTonne)}
      </p>
    </> : !error && <p>Loading…</p>}
  </aside>;
}

function Column({ bar, onPick }: { bar: Bar; onPick?: () => void }) {
  const body = <>
    <span className="wren-bar-total" aria-hidden="true">{bar.total > 0 ? tonnes(bar.total) + " t" : ""}</span>
    <span className="wren-bar" aria-hidden="true">
      {bar.segments.map((s) => <i key={s.id} style={{ height: `${s.share * BAR_HEIGHT}px`, background: s.color }} />)}
    </span>
    <span className="wren-bar-label" aria-hidden="true">{bar.label}</span>
    <span className="wren-bar-tip" aria-hidden="true">
      <strong>{bar.name} · {tonnes(bar.total)} t</strong>
      {bar.segments.map((s) => <span key={s.id}><i style={{ background: s.color }} />{s.label}<b>{tonnes(s.tons)} t</b></span>)}
      {onPick && <em>Select to see its months</em>}
    </span>
  </>;
  return <li>{onPick
    ? <button className="wren-bar-column" onClick={onPick} aria-label={`${bar.description}. Show its months`}>{body}</button>
    : <div className="wren-bar-column" tabIndex={0} role="img" aria-label={bar.description}>{body}</div>}
  </li>;
}

function Chart({ history }: { history: Connected }) {
  const [params, setParams] = useSearchParams();
  const years = history.years.map((y) => y.year);
  const asked = params.get("year");
  const year = asked && years.includes(asked) ? asked : null;
  // Replace the entry so the page's Back still leaves the page instead of stepping through years.
  const pick = (next: string | null) => setParams((current) => {
    const updated = new URLSearchParams(current);
    if (next) updated.set("year", next);
    else updated.delete("year");
    return updated;
  }, { replace: true });
  const bars = year ? monthBars(history.months, year) : yearBars(history.years);
  const legend = presentKinds(year ? history.months.filter((m) => m.month.startsWith(year)) : history.years);
  const index = year ? years.indexOf(year) : -1;
  const purchases = year ? history.purchases.filter((p) => p.day.startsWith(year)) : [];
  const yearTotal = bars.reduce((sum, bar) => sum + bar.total, 0);
  return <section className="wren-card wren-years" aria-labelledby="wren-years-title">
    <header>
      {year ? <div className="wren-year-nav">
        <button className="wren-chip" onClick={() => pick(null)}><ArrowLeft size={14} aria-hidden="true" /> All years</button>
        <button className="wren-step" aria-label="Previous year" disabled={index <= 0} onClick={() => pick(years[index - 1]!)}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <h2 id="wren-years-title">{year} by month</h2>
        <button className="wren-step" aria-label="Next year" disabled={index >= years.length - 1} onClick={() => pick(years[index + 1]!)}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div> : <h2 id="wren-years-title">Tonnes per year</h2>}
      <ul className="wren-legend">
        {legend.map((k) => <li key={k.id}><i style={{ background: k.color }} />{k.label}</li>)}
      </ul>
      <p className="wren-chart-note">{year
        ? `${tonnes(yearTotal)} t · ${purchases.length} ${purchases.length === 1 ? "purchase" : "purchases"} · ` +
          usd.format(purchases.reduce((sum, p) => sum + (p.usdCents ?? 0), 0) / 100)
        : "Select a year to see it month by month."}</p>
    </header>
    <ol className={"wren-bars" + (year ? " is-months" : "")}
      style={{ gridTemplateColumns: `repeat(${Math.max(bars.length, 1)}, minmax(0, 1fr))` }}>
      {bars.map((bar) => <Column key={bar.key} bar={bar} onPick={year ? undefined : () => pick(bar.key)} />)}
    </ol>
  </section>;
}

function Purchases({ history }: { history: Connected }) {
  const [all, setAll] = useState(false);
  const rows = all ? history.purchases : history.purchases.slice(0, SHOWN_PURCHASES);
  const paid = history.paidUsdCents / 100;
  return <section className="wren-card wren-purchases" aria-labelledby="wren-purchases-title">
    <header>
      <h2 id="wren-purchases-title">Purchases</h2>
      <div className="wren-spent">
        <strong>{usd.format(paid)}</strong>
        <span>
          paid in {history.purchases.length} purchases
          {history.tons > 0 && <> · about {usd.format(paid / history.tons)} per tonne</>}
        </span>
      </div>
    </header>
    {history.purchases.length ? <div className="wren-table-scroll">
      <table>
        <thead><tr><th>Date</th><th>For</th><th>Tonnes</th><th>Paid</th><th><span className="st-sr-only">Certificate</span></th></tr></thead>
        <tbody>{rows.map((p, index) => <tr key={p.day + index}>
          <td><time dateTime={p.day}>{dateLabel(p.day, { day: "numeric", month: "short", year: "numeric" })}</time></td>
          <td><span className="wren-kinds">{p.kinds.map((id) => <i key={id} style={{ background: kind(id).color }} />)}{purchaseLabel(p.kinds)}</span></td>
          <td>{tonnes(p.tons)} t</td>
          <td>{p.usdCents === null ? "—" : usd.format(p.usdCents / 100)}</td>
          <td>{p.certificate && <External href={p.certificate}>Certificate</External>}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p>No purchases yet.</p>}
    {history.purchases.length > SHOWN_PURCHASES &&
      <button className="wren-more" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? "Show recent only" : `Show all ${history.purchases.length}`}
      </button>}
  </section>;
}

function Projects({ history }: { history: Connected }) {
  const largest = Math.max(history.earlierProjectsTons, ...history.projects.map((p) => p.tons), 0);
  const bar = (value: number) => <span className="wren-project-bar" aria-hidden="true">
    <i style={{ width: `${largest ? value / largest * 100 : 0}%` }} />
  </span>;
  return <section className="wren-card wren-projects" aria-labelledby="wren-projects-title">
    <header>
      <h2 id="wren-projects-title">Where your tonnes went</h2>
      <p>Wren Classic portfolio, all purchases. Open a project on Wren to read about it.</p>
    </header>
    <ul>
      {history.projects.map((p) => <li key={p.name}>
        <span className="wren-project-name">{p.url ? <External href={p.url}>{p.name}</External> : p.name}</span>
        <strong>{tonnes(p.tons)} t</strong>
        {bar(p.tons)}
      </li>)}
      {history.earlierProjectsTons > 0 && <li className="wren-project-earlier">
        <span className="wren-project-name">
          <External href={`${WREN}/projects`}>Earlier projects, since retired</External>
        </span>
        <strong>{tonnes(history.earlierProjectsTons)} t</strong>
        {bar(history.earlierProjectsTons)}
      </li>}
    </ul>
  </section>;
}

function Ledger({ history, refresh }: { history: Connected; refresh: () => void }) {
  const updated = readingTime(history.updated);
  return <>
    <div className="wren-row">
      <TokenGoal onRecorded={refresh} />
      <Chart history={history} />
    </div>
    <div className="wren-row">
      <Purchases history={history} />
      <Projects history={history} />
    </div>
    <footer className="wren-page-footer">
      <p>
        {history.stale ? "Wren could not be reached; showing the reading from " : "Updated from Wren "}{updated}
        {history.stale ? ". " : ", and again daily. "}
        <button className="wren-more" onClick={refresh}>Refresh</button>
      </p>
      <p>Amounts are in US dollars, as Wren reports them. Comparisons are Wren’s own estimates.</p>
    </footer>
  </>;
}

function Head({ history, onBack }: { history: Connected | null; onBack: () => void }) {
  const eq = history?.equivalents;
  return <header className="wren-head">
    <button className="wren-back" aria-label="Back" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" /></button>
    <h1><img src={wrenLogo} alt="Wren" width="190" height="41" /></h1>
    {history && <div className="wren-lifetime">
      <p className="wren-total">{tonnes(history.tons)} <small>t CO₂e</small></p>
      <p>
        {history.since ? `offset since ${monthYear(history.since)}` : "offset so far"}
        {history.inProgressTons > 0 && ` · ${tonnes(history.inProgressTons)} t being certified`}
      </p>
    </div>}
    {eq && <dl className="wren-equivalents">
      <div><dt>Trees, per year</dt><dd>≈{Math.round(eq.treesPerYear)}</dd></div>
      <div><dt>Km not driven</dt><dd>≈{approx.format(eq.kmDriven)}</dd></div>
      <div><dt>Flights</dt><dd>≈{Math.round(eq.flights)}</dd></div>
    </dl>}
    <External className="wren-open" href={`${WREN}/dashboard`}>Wren dashboard</External>
  </header>;
}

export default function WrenPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [revision, setRevision] = useState(0);
  // A manual refresh asks the monitor to read Wren again instead of serving its hourly copy.
  const { data, error, refresh } = usePoll<WrenHistory>(
    revision ? `/api/wren/history?refresh=1&r=${revision}` : "/api/wren/history", 3600000, true, "when-stale");
  const back = () => location.key !== "default" ? navigate(-1) : navigate(withWorkmode("/", isWorkmode(location.search)));
  return <article className="wren-page">
    <Head history={data?.connected ? data : null} onBack={back} />
    {error && <Notice retry={refresh}>{error}</Notice>}
    {data?.connected === false && <Notice>
      Connect your Wren account with <code>python3 -m sm_manager.wren connect</code> to see your offsets here.
    </Notice>}
    {data?.connected ? <Ledger history={data} refresh={() => setRevision((r) => r + 1)} /> :
      !data && !error && <p className="wren-loading">Reading your Wren history…</p>}
  </article>;
}
