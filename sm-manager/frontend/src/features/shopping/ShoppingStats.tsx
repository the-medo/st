import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChartNoAxesCombined,
  Package,
  Plus,
  ReceiptText,
  RefreshCw,
  Tags,
} from "lucide-react";
import { api } from "../../lib/api";
import { Notice } from "../../components/Ui";
import { dateLabel } from "../token-activity/calendar";
import {
  bounds,
  previousPeriod,
  classify,
  money,
  monthLabel,
  number,
  summarize,
  trend,
  type Grain,
  type Report,
  type Receipt,
  type Status,
  type Summary,
} from "./model";
import { LineChart, ShoppingCalendar } from "./Charts";
import { Shot, ItemExplorer, PurchaseHistory } from "./Details";
import { CategoryEditor, PurchaseForm } from "./Editors";
import "./shopping.css";

const views = [
  { name: "Overview", icon: ChartNoAxesCombined },
  { name: "Items", icon: Package },
  { name: "Purchases", icon: ReceiptText },
  { name: "Categories", icon: Tags },
] as const;
const grains: Grain[] = ["Day", "Week", "Month"];
function Overview({
  data,
  comparison,
  annual,
  years,
  firstPurchase,
  year,
  today,
  month,
  grain,
  setGrain,
  openReceipt,
  openItem,
  groupBy,
}: {
  data: Summary;
  comparison: { total: number; label: string } | null;
  annual: Summary;
  years: string[];
  firstPurchase: string;
  year: string;
  today: string;
  month: string;
  grain: Grain;
  setGrain: (g: Grain) => void;
  openReceipt: (r: Receipt) => void;
  openItem: (key: string) => void;
  groupBy: (kind: string, key: string) => void;
}) {
  const [dimension, breakdown] = useState("Categories");
  const { start, end } =
      year === "all"
        ? { start: firstPurchase, end: today }
        : bounds(year, month, today),
    count = data.orders.length,
    series = trend(data.orders, start, end, grain);
  const frequent = [...data.items]
    .sort((a, b) => b.history.length - a.history.length || b.amount - a.amount)
    .slice(0, 4);
  const spenders = [...data.items]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 6);
  const groups = [
    ...(dimension === "Categories" ? data.categories : data.merchants),
  ].sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="shop-feature">
        <section className="shop-hero">
          <header>
            <h2>Total spent</h2>
            <div className="shop-switch">
              {grains.map((g) => (
                <button
                  key={g}
                  aria-pressed={grain === g}
                  onClick={() => setGrain(g)}
                >
                  {g}
                </button>
              ))}
            </div>
          </header>
          <div className="shop-amount" title={money(data.total)}>
            {number(data.total / 100, 0)}
            <span>Kč</span>
          </div>
          <div className="shop-caption">
            {year === "all" ? "All years" : month ? monthLabel(month) : year} ·
            Kč per {grain.toLowerCase()}
            {comparison && (
              <span className="shop-comparison">
                {" "}
                {data.total >= comparison.total ? "+" : "−"}
                {comparison.total > 0
                  ? number(
                      (100 * Math.abs(data.total - comparison.total)) /
                        comparison.total,
                      1,
                    ) + "%"
                  : money(Math.abs(data.total - comparison.total), 0)}{" "}
                vs {comparison.label}
              </span>
            )}
          </div>
          <LineChart
            points={series}
            grain={grain}
            start={start}
            end={end}
            label={"Spending by " + grain.toLowerCase()}
          />
          <div className="shop-statline">
            <div>
              <strong>{count}</strong>
              <small>Purchases</small>
            </div>
            <div>
              <strong>{count ? money(data.total / count, 0) : "—"}</strong>
              <small>Avg / purchase</small>
            </div>
            <div>
              <strong>
                {series.length > 0 ? money(data.total / series.length, 0) : "—"}
              </strong>
              <small>Avg / calendar {grain.toLowerCase()}</small>
            </div>
          </div>
        </section>
        <section className="shop-shelf">
          <header>
            <h2>Frequently bought</h2>
            <button className="shop-link" onClick={() => openItem("")}>
              All items <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          </header>
          <div>
            {frequent.map((item) => (
              <button
                key={item.key}
                className="shop-tile"
                onClick={() => openItem(item.key)}
              >
                <Shot src={item.image} />
                <span>
                  <strong>{item.name}</strong>
                  <small>{item.history.length} buys</small>
                </span>
              </button>
            ))}
          </div>
          {!frequent.length && <p>No itemized purchases in this period.</p>}
        </section>
      </div>
      <ShoppingCalendar
        year={year}
        years={years}
        today={today}
        orders={annual.orders}
        open={openReceipt}
      />
      <div className="shop-lower">
        <section className="shop-panel">
          <header>
            <h2>Top items by spend</h2>
          </header>
          <div className="shop-tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Bought</th>
                  <th>Spent</th>
                </tr>
              </thead>
              <tbody>
                {spenders.map((i) => (
                  <tr key={i.key}>
                    <td>
                      <button
                        className="shop-link shop-product"
                        onClick={() => openItem(i.key)}
                      >
                        <Shot src={i.image} />
                        {i.name}
                      </button>
                    </td>
                    <td>
                      {number(i.qty)} {i.unit}
                    </td>
                    <td>{money(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="shop-panel">
          <header>
            <h2>Breakdown</h2>
            <div className="shop-switch">
              {["Categories", "Merchants"].map((k) => (
                <button
                  key={k}
                  aria-pressed={dimension === k}
                  onClick={() => breakdown(k)}
                >
                  {k}
                </button>
              ))}
            </div>
          </header>
          {groups.map(([k, v]) => (
            <button
              key={k}
              className="shop-group"
              onClick={() => groupBy(dimension, k)}
            >
              <span>{k}</span>
              <b>{money(v)}</b>
            </button>
          ))}
          {dimension === "Categories" && (
            <small>
              Item totals exclude receipt-level fees and adjustments.
            </small>
          )}
        </section>
      </div>
    </>
  );
}

export default function ShoppingStats() {
  const [selectedYear, setYear] = useState(""),
    [report, setReport] = useState<Report | null>(null),
    [status, setStatus] = useState<Status>({ running: false, message: "" }),
    [error, setError] = useState("");
  const [view, setView] = useState<(typeof views)[number]["name"]>("Overview"),
    [merchant, setMerchant] = useState("Rohlík"),
    [category, setCategory] = useState(""),
    [month, setMonth] = useState(""),
    [grain, setGrain] = useState<Grain>("Month");
  const [item, setItem] = useState(""),
    [receipt, setReceipt] = useState(""),
    [adding, setAdding] = useState(false),
    [revision, refresh] = useState(0);
  const [prior, setPrior] = useState<Report | null>(null);
  const autoAttempt = useRef(false);
  const reload = useCallback(() => refresh((v) => v + 1), []);
  useEffect(() => {
    const abort = new AbortController();
    api<Report>(
      "/api/shopping" +
        (selectedYear ? "?year=" + encodeURIComponent(selectedYear) : ""),
      { signal: abort.signal },
    )
      .then((data) => {
        if (!abort.signal.aborted) {
          setReport(data);
          setCategory((current) =>
            current && !data.categories.some((c) => c.name === current)
              ? ""
              : current,
          );
          setStatus(data.sync);
          setError("");
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e.message));
      });
    return () => abort.abort();
  }, [selectedYear, revision]);
  const previousYear =
    report && report.year !== "all" ? String(+report.year - 1) : "";
  const hasPrevious = !!report?.years.includes(previousYear);
  useEffect(() => {
    if (!hasPrevious) return;
    const abort = new AbortController();
    api<Report>("/api/shopping?year=" + previousYear, { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setPrior(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setPrior(null);
      });
    return () => abort.abort();
  }, [previousYear, hasPrevious, report?.lastSync]);
  async function post<T>(action: string, body: unknown) {
    return api<T>("/api/shopping/" + action, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SM-Token": report?.token ?? "",
      },
      body: JSON.stringify(body),
    });
  }
  async function sync() {
    try {
      setStatus(await post<Status>("sync", {}));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync unavailable");
    }
  }
  useEffect(() => {
    if (!report || autoAttempt.current) return;
    autoAttempt.current = true;
    if (!report.sync.running && report.lastSync?.slice(0, 10) !== report.today)
      void sync();
  }, [report]);
  useEffect(() => {
    if (!status.running) return;
    let active = true;
    let nextRefresh = Date.now() + 15000;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api<Status>("/api/shopping/sync");
        if (!active) return;
        setStatus(next);
        if (next.running && Date.now() >= nextRefresh) {
          nextRefresh = Date.now() + 15000;
          reload();
        }
        if (!next.running) {
          reload();
          return;
        }
      } catch (e) {
        if (!active) return;
        setError(e instanceof Error ? e.message : "Could not check sync");
      }
      if (active) timer = setTimeout(poll, 2300);
    };
    timer = setTimeout(poll, 700);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [status.running, reload]);
  async function save(path: string, payload: unknown) {
    const value = await post<{ id?: string; date?: string }>(path, payload);
    if (path === "purchases" && value.id && value.date) {
      setReceipt(value.id);
      setMonth("");
      setMerchant("");
      setCategory("");
      setYear(value.date.slice(0, 4));
      setView("Purchases");
    }
    reload();
  }
  const classifyLine = useMemo(
    () => (report ? classify(report) : () => ""),
    [report],
  );
  const all = report?.receipts ?? [];
  const merchants = useMemo(
    () => [...new Set(all.map((r) => r.merchant))].sort(),
    [all],
  );
  const effectiveMerchant =
    merchant === "Rohlík" && !merchants.includes("Rohlík") ? "" : merchant;
  const annual = useMemo(
    () =>
      summarize(
        all.filter(
          (r) => !effectiveMerchant || r.merchant === effectiveMerchant,
        ),
        classifyLine,
        category,
      ),
    [all, effectiveMerchant, classifyLine, category],
  );
  const data = useMemo(
    () =>
      month
        ? summarize(
            annual.orders
              .map((o) => o.receipt)
              .filter((r) => r.date.startsWith(month)),
            classifyLine,
            category,
          )
        : annual,
    [annual, month, classifyLine, category],
  );
  const comparison = useMemo(() => {
    if (!report || report.year === "all") return null;
    const period = previousPeriod(report.year, month, report.today);
    const input = [report, prior].find(
      (r) => r?.year === period.start.slice(0, 4),
    );
    if (!input) return null;
    const rows = input.receipts.filter(
      (r) =>
        r.date >= period.start &&
        r.date <= period.end &&
        (!effectiveMerchant || r.merchant === effectiveMerchant),
    );
    if (!rows.length) return null;
    return {
      total: summarize(rows, classifyLine, category).total,
      label: period.label,
    };
  }, [report, prior, month, effectiveMerchant, classifyLine, category]);
  function openItem(key: string) {
    setItem(key);
    setView("Items");
  }
  function openReceipt(r: Receipt) {
    if (month && !r.date.startsWith(month)) setMonth("");
    setReceipt(r.id);
    setView("Purchases");
  }
  if (!report)
    return (
      <Notice retry={reload}>{error || "Loading shopping history…"}</Notice>
    );
  const year = report.year;
  return (
    <div className="shopping-page">
      <header className="shop-title">
        <div>
          <h1>
            Shopping <em>stats</em>
          </h1>
          <p>
            {report.lastSync
              ? "Rohlík synced " +
                new Date(report.lastSync).toLocaleDateString()
              : "Your purchase history"}
          </p>
        </div>
        <div className="shop-actions">
          <button disabled={status.running} onClick={() => void sync()}>
            <RefreshCw size={14} />
            {status.running ? "Syncing…" : "Sync Rohlík"}
          </button>
          <button className="shop-primary" onClick={() => setAdding(!adding)}>
            <Plus size={15} /> Add purchase
          </button>
        </div>
      </header>
      {error && <Notice retry={reload}>{error}</Notice>}
      {status.message && (
        <p className="shop-status" role="status">
          {status.message}
        </p>
      )}
      <nav className="shop-tabs" aria-label="Shopping views">
        {views.map(({ name, icon: Icon }) => (
          <button
            key={name}
            aria-pressed={view === name}
            onClick={() => setView(name)}
          >
            <Icon size={15} aria-hidden="true" />
            {name}
          </button>
        ))}
      </nav>
      {adding && (
        <PurchaseForm
          model={report}
          today={report.today}
          save={save}
          close={() => setAdding(false)}
        />
      )}
      {view !== "Categories" && (
        <div className="shop-filters">
          <label>
            <span>Year</span>
            <select
              aria-label="Year"
              value={year}
              onChange={(e) => {
                setYear(e.target.value);
                setMonth("");
                setReceipt("");
              }}
            >
              <option value="all">All years</option>
              {report.years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Period</span>
            <select
              disabled={year === "all"}
              aria-label="Period"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            >
              <option value="">
                {year === "all" ? "Full history" : "Full year"}
              </option>
              {Array.from(
                { length: year === "all" ? 0 : 12 },
                (_, i) => year + "-" + String(i + 1).padStart(2, "0"),
              )
                .filter((m) => m <= report.today.slice(0, 7))
                .map((m) => (
                  <option key={m} value={m}>
                    {dateLabel(m + "-01", { month: "long" })}
                  </option>
                ))}
            </select>
          </label>
          <label>
            <span>Merchant</span>
            <select
              aria-label="Merchant"
              value={effectiveMerchant}
              onChange={(e) => setMerchant(e.target.value)}
            >
              <option value="">All merchants</option>
              {[
                ...new Set([
                  ...merchants,
                  ...(effectiveMerchant ? [effectiveMerchant] : []),
                ]),
              ].map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Category</span>
            <select
              aria-label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">All categories</option>
              {report.categories.map((c) => (
                <option key={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {view === "Overview" && (
        <Overview
          data={data}
          comparison={comparison}
          annual={annual}
          years={report.years}
          firstPurchase={all.at(-1)?.date ?? report.today}
          year={year}
          month={month}
          today={report.today}
          grain={grain}
          setGrain={setGrain}
          openReceipt={openReceipt}
          openItem={openItem}
          groupBy={(kind, k) => {
            if (kind === "Categories") {
              setCategory(k);
              openItem("");
            } else {
              setMerchant(k);
              setView("Purchases");
            }
          }}
        />
      )}
      {view === "Items" && (
        <ItemExplorer
          items={data.items}
          selected={item}
          select={setItem}
          open={openReceipt}
        />
      )}
      {view === "Purchases" && (
        <PurchaseHistory
          receipts={data.orders.map((o) => o.receipt)}
          selected={receipt}
          select={setReceipt}
          openItem={(key) => {
            setCategory("");
            openItem(key);
          }}
        />
      )}
      {view === "Categories" && (
        <CategoryEditor
          model={{
            version: report.version,
            categories: report.categories,
            rules: report.rules,
          }}
          save={save}
        />
      )}
    </div>
  );
}
