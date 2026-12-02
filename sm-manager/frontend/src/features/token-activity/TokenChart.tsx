import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { agents, compact, cumulativeDays, dateLabel, exact, sum, type DateRange, type Day } from "./calendar";
import { TokenTooltip } from "./TokenTooltip";

export function TokenChart({ days: daily, cumulative = false, highlight = null, onInspect }: {
  days: Day[];
  cumulative?: boolean;
  highlight?: DateRange | null;
  onInspect?: (dates: DateRange | null) => void;
}) {
  const days = useMemo(() => cumulative ? cumulativeDays(daily) : daily, [daily, cumulative]);
  const [cursor, setCursor] = useState<string | null>(null);
  const tooltipId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  function inspect(index: number) {
    const day = days[index];
    if (!day) return;
    setCursor(day.date);
    onInspect?.({ start: day.date, end: day.date });
  }
  function dismiss() {
    setCursor(null);
    onInspect?.(null);
  }
  useEffect(() => {
    if (!cursor) return;
    const outside = (event: globalThis.PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        setCursor(null);
        onInspect?.(null);
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCursor(null);
        onInspect?.(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [cursor, onInspect]);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(200, entry.contentRect.width));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const left = 46,
    rightInset = 18,
    right = width - rightInset,
    top = 14,
    bottom = 152;
  const series = cumulative
    ? [{ id: "token-running-total", values: days.map(sum) }]
    : agents.map(({ id }) => ({ id, values: days.map((day) => day[id]) }));
  const peak = Math.max(1, ...series.map(({ values }) => Math.max(...values)));
  const last = days.length - 1;
  const index = days.findIndex(day => day.date === (highlight
    ? highlight.start === highlight.end ? highlight.start : null
    : cursor ?? (cumulative ? days[last]?.date : null)));
  const selected = days[index];
  const tooltip = cursor && !highlight ? selected : undefined;
  const rangeStart = highlight && highlight.start !== highlight.end
    ? days.findIndex(day => day.date >= highlight.start && day.date <= highlight.end) : -1;
  const rangeEnd = rangeStart < 0 ? -1 : days.reduce((end, day, i) => day.date <= highlight!.end ? i : end, rangeStart);
  const step = 10 ** Math.floor(Math.log10(peak));
  const ceiling = Math.ceil(peak / step) * step;
  const x = (i: number) =>
    left + (days.length > 1 ? i / (days.length - 1) : 0.5) * (right - left);
  const y = (value: number) => bottom - (value / ceiling) * (bottom - top);
  const inspectPointer = (event: PointerEvent<HTMLInputElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    inspect(Math.round(fraction * last));
  };
  const labelCount = Math.max(
    2,
    Math.min(7, Math.floor(width / 90), days.length),
  );
  const ticks = new Set(
    Array.from({ length: labelCount }, (_, i) =>
      Math.round((i * (days.length - 1)) / (labelCount - 1)),
    ),
  );
  return (
    <div ref={ref} className="token-plot">
      <div className="token-plot-canvas">
        <svg
          width="100%"
          height="186"
          viewBox={`0 0 ${width} 186`}
          role="img"
          aria-label={cumulative ? "Cumulative tokens across all agents" :
            "Daily tokens for Codex, Claude Code and Antigravity. Exact values follow in the daily overview."}
        >
          {[0, 1, 2, 3, 4].map((i) => {
            const value = (ceiling * i) / 4;
            return (
              <g key={i}>
                <line
                  x1={left}
                  x2={right}
                  y1={y(value)}
                  y2={y(value)}
                  className="token-guide"
                />
                <text x={left - 9} y={y(value) + 4} textAnchor="end">
                  {compact.format(value)}
                </text>
              </g>
            );
          })}
          {[...ticks].map(
            (i) =>
              days[i] && (
                <text
                  key={i}
                  x={x(i)}
                  y={176}
                  textAnchor={
                    i === 0 ? "start" : i === days.length - 1 ? "end" : "middle"
                  }
                >
                  {dateLabel(days[i]!.date)}
                </text>
              ),
          )}
          {rangeStart >= 0 && (
            <rect className="token-chart-band" data-start={highlight!.start} data-end={highlight!.end}
              x={Math.max(left, x(rangeStart - 0.5))} y={top}
              width={Math.min(right, x(rangeEnd + 0.5)) - Math.max(left, x(rangeStart - 0.5))}
              height={bottom - top} />
          )}
          {series.map(({ id, values }) => {
            const points = values.map((value, i) => `${x(i)},${y(value)}`).join(" ");
            return (
              <g key={id} className={id}>
                {cumulative && values.length > 0 && (
                  <polygon points={`${x(0)},${bottom} ${points} ${x(last)},${bottom}`} fill="currentColor" fillOpacity=".09" />
                )}
                <polyline
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={points}
                />
                {days.length <= 7 &&
                  days.map((day, i) => (
                    <circle
                      key={day.date}
                      cx={x(i)}
                      cy={y(values[i]!)}
                      r="3"
                      fill="currentColor"
                    />
                  ))}
              </g>
            );
          })}
          {selected && (
            <g className="token-chart-selection" data-date={selected.date}>
              <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} className="token-chart-crosshair" />
              {series.map(({ id, values }) => (
                <circle key={id} className={id} cx={x(index)} cy={y(values[index]!)} r="4" fill="currentColor" />
              ))}
            </g>
          )}
        </svg>
        {last >= 0 && (
          <input type="range" min={0} max={last} value={index >= 0 ? index : last} className="token-chart-cursor"
            aria-label={`Inspect ${cumulative ? "cumulative" : "daily"} tokens by date`}
            aria-describedby={tooltip ? tooltipId : undefined}
            aria-valuetext={selected ? `${dateLabel(selected.date)}, ${exact.format(sum(selected))} tokens. ${agents.map(a => a.name + " " + exact.format(selected[a.id])).join(", ")}` : undefined}
            style={{ left, width: `calc(100% - ${left + rightInset}px)`, top, height: bottom - top }}
            onChange={event => inspect(Number(event.currentTarget.value))}
            onFocus={() => inspect(index >= 0 ? index : last)}
            onBlur={dismiss}
            onPointerDown={inspectPointer}
            onPointerMove={event => {
              if (event.pointerType !== "touch") inspectPointer(event);
            }}
            onPointerLeave={event => { if (event.pointerType !== "touch") dismiss(); }}
            onPointerCancel={dismiss}
          />
        )}
        {tooltip && (
          <TokenTooltip id={tooltipId} start={tooltip.date} end={tooltip.date} counts={tooltip} chart
            style={{ top, left: `clamp(0px, ${x(index) + (x(index) + 244 <= width ? 14 : -244)}px, calc(100% - 230px))` }} />
        )}
      </div>
      {cumulative && selected && (
        <div className="token-cumulative-detail">
          <div>
            <time dateTime={selected.date}>{dateLabel(selected.date, { month: "short", day: "numeric", year: "numeric" })}</time>
            <strong>{exact.format(sum(selected))} tokens</strong>
          </div>
          <div>
            {agents.map(a => (
              <span key={a.id}>
                <i className={"token-dot " + a.id} />
                {a.name} {exact.format(selected[a.id])}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
