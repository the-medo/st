import { useCallback, useId, useState, type PointerEvent } from "react";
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

import { ShoppingTooltip } from "./ShoppingTooltip";

const purchaseCount = (n: number) =>
  n === 1 ? "1 purchase" : n + " purchases";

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
    [selected, select] = useState<number | null>(null),
    [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const dismiss = useCallback(() => setAnchor(null), []);
  const tipId = uid + "-reading";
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
  function inspect(event: PointerEvent<HTMLDivElement>) {
    const { clientX } = event;
    const box = event.currentTarget.getBoundingClientRect();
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
  const price = money(point.value) + (unit === "Kč" ? "" : " / " + unit);
  return (
    <div className="shop-chart">
      <div className="shop-plot-grid">
        <div className="shop-axis">
          <span>{money(top, 0).replace(" Kč", "")}</span>
          <span>{money((top + min) / 2, 0).replace(" Kč", "")}</span>
          <span>{money(min, 0).replace(" Kč", "")}</span>
        </div>
        <div
          role="slider"
          tabIndex={0}
          className="shop-plot"
          aria-label={label}
          aria-orientation="horizontal"
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={idx + 1}
          aria-valuetext={reading + " · " + price}
          aria-describedby={anchor ? tipId : undefined}
          onKeyDown={(e) => {
            const next = {
              ArrowLeft: idx - 1,
              ArrowRight: idx + 1,
              ArrowUp: idx + 1,
              ArrowDown: idx - 1,
              Home: 0,
              End: points.length - 1,
            }[e.key];
            if (next === undefined) return;
            e.preventDefault();
            select(Math.min(points.length - 1, Math.max(0, next)));
            setAnchor(e.currentTarget);
          }}
          onFocus={(e) => setAnchor(e.currentTarget)}
          onBlur={dismiss}
          onPointerEnter={(e) => {
            if (e.pointerType === "touch") return;
            setAnchor(e.currentTarget);
            inspect(e);
          }}
          onPointerMove={(e) => {
            if (anchor) inspect(e);
          }}
          onPointerDown={(e) => {
            setAnchor(e.currentTarget);
            inspect(e);
          }}
          onPointerCancel={dismiss}
          onPointerLeave={(e) => {
            if (e.pointerType !== "touch") dismiss();
          }}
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
              strokeOpacity={anchor ? 0.7 : 0.36}
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <i
            style={{ left: x(times[idx]!) + "%", top: y(point.value) + "%" }}
          />
        </div>
        {anchor && (
          <ShoppingTooltip
            id={tipId}
            anchor={anchor}
            x={x(times[idx]!) / 100}
            y={y(point.value) / 100}
            date={reading}
            value={price}
            detail={purchaseCount(point.purchases)}
            dismiss={dismiss}
          />
        )}
      </div>
      <div className="shop-ticks">
        <span>{dateLabel(start ?? points[0]!.date)}</span>
        <span>{dateLabel(end ?? points.at(-1)!.date)}</span>
      </div>
      <div className="shop-reading">
        {reading} · {price}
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
    [calendarYear, setCalendarYear] = useState(today.slice(0, 4)),
    [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const tipId = useId();
  const dismiss = useCallback(() => setAnchor(null), []);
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
  const hoverDate = anchor?.dataset.date;
  const hoverRows = days.get(hoverDate ?? "") ?? [];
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
          aria-describedby={hoverDate === d ? tipId : undefined}
          onFocus={(e) => setAnchor(e.currentTarget)}
          onBlur={dismiss}
          onPointerEnter={(e) => {
            if (e.pointerType !== "touch" && !e.currentTarget.disabled)
              setAnchor(e.currentTarget);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== "touch") dismiss();
          }}
          onPointerCancel={dismiss}
          onClick={(e) => {
            pick(d);
            setAnchor(e.currentTarget);
          }}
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
      {anchor && hoverDate?.startsWith(year) && (
        <ShoppingTooltip
          id={tipId}
          anchor={anchor}
          date={dateLabel(hoverDate, {
            weekday: "short",
            day: "numeric",
            month: "short",
            year: "numeric",
          })}
          value={
            metric === "Spend"
              ? money(amount(hoverRows))
              : purchaseCount(hoverRows.length)
          }
          detail={
            metric === "Spend"
              ? purchaseCount(hoverRows.length)
              : money(amount(hoverRows)) + " spent"
          }
          dismiss={dismiss}
        />
      )}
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
