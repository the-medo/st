import { useEffect, useMemo, useRef, useState } from "react";
import { agents, compact, cumulativeDays, dateLabel, exact, sum, type Day } from "./calendar";

export function TokenChart({ days: daily, cumulative = false }: { days: Day[]; cumulative?: boolean }) {
  const days = useMemo(() => cumulative ? cumulativeDays(daily) : daily, [daily, cumulative]);
  const [cursor, setCursor] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.max(200, entry.contentRect.width));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const left = 46,
    right = width - 18,
    top = 14,
    bottom = 152;
  const series = cumulative
    ? [{ id: "token-running-total", values: days.map(sum) }]
    : agents.map(({ id }) => ({ id, values: days.map((day) => day[id]) }));
  const peak = Math.max(1, ...series.map(({ values }) => Math.max(...values)));
  const last = days.length - 1;
  const index = Math.min(cursor ?? last, last);
  const selected = cumulative ? days[index] : undefined;
  const step = 10 ** Math.floor(Math.log10(peak));
  const ceiling = Math.ceil(peak / step) * step;
  const x = (i: number) =>
    left + (days.length > 1 ? i / (days.length - 1) : 0.5) * (right - left);
  const y = (value: number) => bottom - (value / ceiling) * (bottom - top);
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
            <g className="token-running-total">
              <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="3 4" opacity=".55" />
              <circle cx={x(index)} cy={y(sum(selected))} r="4" fill="currentColor" />
            </g>
          )}
        </svg>
        {selected && last > 0 && (
          <input type="range" min={0} max={last} value={index} className="token-chart-cursor"
            aria-label="Inspect cumulative tokens by date"
            aria-valuetext={`${dateLabel(selected.date)}, ${exact.format(sum(selected))} tokens. ${agents.map(a => a.name + " " + exact.format(selected[a.id])).join(", ")}`}
            style={{ left, width: right - left, top, height: bottom - top }}
            onChange={event => setCursor(Number(event.currentTarget.value))}
            onPointerMove={event => {
              if (event.pointerType !== "mouse") return;
              const rect = event.currentTarget.getBoundingClientRect();
              const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
              setCursor(Math.round(fraction * last));
            }}
            onPointerLeave={event => { if (event.pointerType === "mouse") setCursor(null); }}
          />
        )}
      </div>
      {selected && (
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
