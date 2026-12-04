import { useId, useState } from "react";
import {
  asDate,
  activityLevel,
  activityThresholds,
  dateLabel,
} from "../token-activity/calendar";
import {
  day,
  iso,
  money,
  type Grain,
  type Point,
  type Summary,
  type Receipt,
} from "./model";

export function LineChart({
  points,
  unit = "Kč",
  label,
  start,
  end,
  grain = "Day",
}: {
  points: Point[];
  unit?: string;
  label: string;
  start?: string;
  end?: string;
  grain?: Grain;
}) {
  const uid = useId(),
    [selected, select] = useState<number | null>(null);
  if (!points.length) return <p>No observations in this period.</p>;
  const idx = Math.min(selected ?? points.length - 1, points.length - 1),
    point = points[idx]!;
  const max = Math.max(1, ...points.map((p) => p.value)),
    min = Math.min(0, ...points.map((p) => p.value));
  const scale = 10 ** Math.floor(Math.log10(max - min)) / 2,
    top = Math.ceil(max / scale) * scale;
  const times = points.map((p) => +asDate(p.date)),
    first = times[0]!,
    last = times.at(-1)!;
  const x = (t: number) =>
    last === first ? 50 : 1 + (98 * (t - first)) / (last - first);
  const y = (v: number) => 96 - (90 * (v - min)) / (top - min);
  const coords = points
    .map((p, i) => x(times[i]!) + "," + y(p.value))
    .join(" ");
  function inspect(clientX: number, box: DOMRect) {
    const t =
      first +
      (last - first) *
        Math.min(
          1,
          Math.max(0, ((clientX - box.left) / box.width - 0.01) / 0.98),
        );
    let nearest = 0;
    for (let i = 1; i < times.length; i++)
      if (Math.abs(times[i]! - t) < Math.abs(times[nearest]! - t)) nearest = i;
    select(nearest);
  }
  const displayStart = start && start > point.date ? start : point.date;
  const lastDayOfWeek = iso(+asDate(point.date) + 6 * day);
  const reading =
    grain === "Month"
      ? dateLabel(point.date, { month: "long", year: "numeric" })
      : grain === "Week"
        ? dateLabel(displayStart) +
          " – " +
          dateLabel(end && end < lastDayOfWeek ? end : lastDayOfWeek, {
            month: "short",
            day: "numeric",
            year: "numeric",
          })
        : dateLabel(point.date, {
            month: "short",
            day: "numeric",
            year: "numeric",
          });
  return (
    <div className="shop-chart">
      <div className="shop-plot-grid">
        <div className="shop-axis">
          <span>{money(top, 0).replace(" Kč", "")}</span>
          <span>{money((top + min) / 2, 0).replace(" Kč", "")}</span>
          <span>{money(min, 0).replace(" Kč", "")}</span>
        </div>
        <button
          type="button"
          className="shop-plot"
          aria-label={label + ". Use left and right arrows to inspect points."}
          onKeyDown={(e) => {
            if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
              e.preventDefault();
              select(
                Math.max(
                  0,
                  Math.min(
                    points.length - 1,
                    idx + (e.key === "ArrowLeft" ? -1 : 1),
                  ),
                ),
              );
            }
          }}
          onPointerMove={(e) =>
            inspect(e.clientX, e.currentTarget.getBoundingClientRect())
          }
          onPointerDown={(e) =>
            inspect(e.clientX, e.currentTarget.getBoundingClientRect())
          }
        >
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={uid} x2="0" y2="1">
                <stop stopColor="currentColor" stopOpacity=".22" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            <polygon
              fill={`url(#${uid})`}
              points={`${x(first)},100 ${coords} ${x(last)},100`}
            />
            <polyline
              points={coords}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
            />
            <line
              x1={x(times[idx]!)}
              x2={x(times[idx]!)}
              y1="0"
              y2="100"
              stroke="currentColor"
              strokeOpacity=".4"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <i
            style={{ left: x(times[idx]!) + "%", top: y(point.value) + "%" }}
          />
        </button>
      </div>
      <div className="shop-ticks">
        <span>{dateLabel(start ?? points[0]!.date)}</span>
        <span>{dateLabel(end ?? points.at(-1)!.date)}</span>
      </div>
      <div className="shop-reading" aria-live="polite">
        {reading} · {money(point.value)}
        {unit !== "Kč" ? " / " + unit : ""}
      </div>
    </div>
  );
}

export function ShoppingCalendar({
  year: scope,
  years,
  today,
  orders,
  open,
}: {
  year: string;
  years: string[];
  today: string;
  orders: Summary["orders"];
  open: (r: Receipt) => void;
}) {
  const [metric, setMetric] = useState("Spend"),
    [picked, pick] = useState(""),
    [calendarYear, setCalendarYear] = useState(today.slice(0, 4));
  const year = scope === "all" ? calendarYear : scope;
  const first = +asDate(year + "-01-01"),
    last = +asDate(year + "-12-31");
  const offset = (asDate(year + "-01-01").getUTCDay() + 6) % 7;
  const days = new Map<string, Summary["orders"]>();
  for (const order of orders) {
    const d = order.receipt.date;
    if (!d.startsWith(year)) continue;
    const rows = days.get(d) ?? [];
    rows.push(order);
    days.set(d, rows);
  }
  const amount = (rows: Summary["orders"]) =>
    rows.reduce((s, o) => s + o.spend, 0);
  const measure = (rows: Summary["orders"]) =>
    metric === "Spend" ? amount(rows) : rows.length;
  const thresholds = activityThresholds([...days.values()].map(measure));
  const date = picked.startsWith(year)
      ? picked
      : (days.keys().next().value ??
        (year === today.slice(0, 4) ? today : year + "-12-31")),
    rows = days.get(date) ?? [];
  function grid(start: number, end: number) {
    const col = (d: number) => Math.floor(((d - first) / day + offset) / 7);
    const cols = col(end) - col(start) + 1,
      boxes = [],
      labels = [];
    for (let t = start; t <= end; t += day) {
      const d = iso(t),
        c = col(t) - col(start) + 1,
        weekday = ((t - first) / day + offset) % 7,
        list = days.get(d) ?? [],
        val = measure(list);
      if (d.endsWith("-01"))
        labels.push(
          <span key={d} style={{ gridColumn: c, gridRow: 1 }}>
            {dateLabel(d, { month: "short" })}
          </span>,
        );
      boxes.push(
        <button
          type="button"
          key={d}
          data-date={d}
          data-level={activityLevel(val, thresholds)}
          disabled={d > today}
          aria-pressed={d === date}
          aria-label={
            d + " · " + (metric === "Spend" ? money(val) : val + " purchases")
          }
          tabIndex={d === date ? 0 : -1}
          style={{ gridColumn: c, gridRow: weekday + 2 }}
          onClick={() => pick(d)}
          onKeyDown={(e) => {
            const delta = (
              {
                ArrowLeft: -7,
                ArrowRight: 7,
                ArrowUp: -1,
                ArrowDown: 1,
              } as Record<string, number>
            )[e.key];
            if (!delta) return;
            e.preventDefault();
            const next = iso(t + delta * day);
            const buttons = e.currentTarget
              .closest("section")
              ?.querySelectorAll<HTMLButtonElement>(
                `[data-date="${next}"]:not(:disabled)`,
              );
            const target = Array.from(buttons ?? []).find(
              (el) => el.offsetWidth,
            );
            if (target) {
              pick(next);
              target.focus();
            }
          }}
        />,
      );
    }
    return (
      <div className="shop-map">
        <div className="shop-weekdays">
          {["Mo", "", "We", "", "Fr", "", "Su"].map((x, i) => (
            <span key={i}>{x}</span>
          ))}
        </div>
        <div
          className="shop-cells"
          style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))` }}
        >
          {labels}
          {boxes}
        </div>
      </div>
    );
  }
  return (
    <section className="shop-panel shop-calendar">
      <header>
        <div>
          <h2>
            Shopping calendar{" "}
            {scope === "all" ? (
              <select
                aria-label="Calendar year"
                value={year}
                onChange={(e) => setCalendarYear(e.target.value)}
              >
                {years.map((y) => (
                  <option key={y}>{y}</option>
                ))}
              </select>
            ) : (
              <em>{year}</em>
            )}
          </h2>
          <small>
            {days.size} shopping days ·{" "}
            {metric === "Spend" ? "Amount spent" : "Purchases"} per day
          </small>
        </div>
        <div className="shop-switch">
          {["Spend", "Purchases"].map((m) => (
            <button
              key={m}
              aria-pressed={m === metric}
              onClick={() => setMetric(m)}
            >
              {m}
            </button>
          ))}
        </div>
      </header>
      <div className="shop-map-wide">{grid(first, last)}</div>
      <div className="shop-map-mobile">
        {grid(first, Date.UTC(+year, 5, 30))}
        {grid(Date.UTC(+year, 6, 1), last)}
      </div>
      <div className="shop-map-foot">
        <div aria-live="polite">
          <strong>{dateLabel(date)}</strong> · {money(amount(rows))} ·{" "}
          {rows.length} {rows.length === 1 ? "purchase" : "purchases"}{" "}
          {rows.map((o) => (
            <button
              key={o.receipt.id}
              className="shop-link"
              onClick={() => open(o.receipt)}
            >
              {o.receipt.merchant} receipt →
            </button>
          ))}
        </div>
        <small>
          Less{" "}
          {[0, 1, 2, 3, 4].map((v) => (
            <i key={v} data-level={v} />
          ))}{" "}
          More
        </small>
      </div>
    </section>
  );
}
