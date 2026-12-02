import { useEffect, useRef, useState } from "react";
import { agents, compact, dateLabel, type Day } from "./calendar";

export function DailyChart({ days }: { days: Day[] }) {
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
  const peak = Math.max(
    1,
    ...days.flatMap((day) => agents.map((a) => day[a.id])),
  );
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
      <svg
        width="100%"
        height="186"
        viewBox={`0 0 ${width} 186`}
        role="img"
        aria-label="Daily tokens for Codex, Claude Code and Antigravity. Exact values follow in the daily overview."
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
        {agents.map((agent) => (
          <g key={agent.id} className={agent.id}>
            <polyline
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={days
                .map((day, i) => `${x(i)},${y(day[agent.id])}`)
                .join(" ")}
            />
            {days.length <= 7 &&
              days.map((day, i) => (
                <circle
                  key={day.date}
                  cx={x(i)}
                  cy={y(day[agent.id])}
                  r="3"
                  fill="currentColor"
                />
              ))}
          </g>
        ))}
      </svg>
    </div>
  );
}
