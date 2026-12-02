import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  agents,
  calendarCells,
  dateLabel,
  exact,
  sum,
  type CalendarMode,
  type Day,
  type calendar,
} from "./calendar";
import { TokenChart } from "./TokenChart";

type Year = ReturnType<typeof calendar>;
const modes: CalendarMode[] = ["Daily", "Weekly", "Cumulative"];

export function ActivityMap({ year, today }: { year: Year; today: string }) {
  const [mode, setMode] = useState<CalendarMode>("Daily");
  const yearStart = year.dates[0]!.date;
  const days = year.dates.filter((day) => day.date <= today);
  return (
    <section className="token-card activity-map" aria-label="Activity calendar">
      <header>
        <h2>Activity calendar</h2>
        <div
          className="token-switch"
          aria-label="Calendar aggregation"
          role="group"
        >
          {modes.map((value) => (
            <button
              key={value}
              aria-pressed={mode === value}
              onClick={() => setMode(value)}
            >
              {value}
            </button>
          ))}
        </div>
      </header>
      {mode === "Cumulative" ? (
        <TokenChart key={yearStart} days={days} cumulative />
      ) : (
        <Heatmap key={yearStart + mode} year={year} days={days} mode={mode} />
      )}
    </section>
  );
}

function Heatmap({ year, days, mode }: { year: Year; days: Day[]; mode: "Daily" | "Weekly" }) {
  const [selected, setSelected] = useState<{
    index: number;
    button: HTMLButtonElement;
  } | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [tab, setTab] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const cells = calendarCells(days, year.offset, mode);
  const positives = days
    .map(sum)
    .filter(Boolean)
    .sort((a, b) => a - b);
  const scale = mode === "Weekly" ? 7 : 1;
  const thresholds = [0.25, 0.5, 0.75].map(
    (q) => (positives[Math.floor((positives.length - 1) * q)] ?? 0) * scale,
  );
  const focusIndex = Math.min(tab ?? cells.length - 1, cells.length - 1);
  const current = selected && cells[selected.index];
  function show(button: HTMLButtonElement, index: number) {
    setSelected({ button, index });
  }
  useLayoutEffect(() => {
    if (!selected) return;
    const place = () => {
      const rect = selected.button.getBoundingClientRect();
      setPosition({
        left: Math.max(
          8,
          Math.min(window.innerWidth - 238, rect.left + rect.width / 2 - 115),
        ),
        top:
          rect.bottom + 145 < window.innerHeight
            ? rect.bottom + 8
            : Math.max(4, rect.top - 140),
      });
    };
    const outside = (e: PointerEvent) => {
      if (e.target !== selected.button) setSelected(null);
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
    };
  }, [selected]);
  useEffect(() => {
    const el = scroll.current;
    const latest = el?.querySelector<HTMLButtonElement>(
      ".token-cell:last-of-type",
    );
    if (el && latest)
      el.scrollLeft =
        latest.offsetLeft - el.clientWidth + latest.offsetWidth + 20;
  }, [days.length]);
  const style = { "--weeks": year.weeks } as CSSProperties;
  return (
    <>
      <div className="token-map-scroll" ref={scroll}>
        <div className="token-map-inner" style={style}>
          <div
            className={"token-grid" + (mode === "Weekly" ? " is-weekly" : "")}
            onPointerLeave={(e) => {
              if (e.pointerType === "mouse") setSelected(null);
            }}
          >
            {cells.map((cell, index) => {
              const value = sum(cell.counts);
              const level = value
                ? 1 + thresholds.filter((t) => value > t).length
                : 0;
              const range =
                cell.start === cell.end
                  ? cell.end
                  : `${cell.start} to ${cell.end}`;
              return (
                <button
                  key={cell.end}
                  type="button"
                  className="token-cell"
                  data-level={level}
                  style={{
                    gridColumn: cell.week + 1,
                    gridRow: mode === "Weekly" ? 1 : cell.weekday + 1,
                  }}
                  aria-label={`${range}, ${exact.format(value)} tokens`}
                  aria-describedby={
                    selected?.index === index ? "token-map-detail" : undefined
                  }
                  tabIndex={index === focusIndex ? 0 : -1}
                  onPointerEnter={(e) => show(e.currentTarget, index)}
                  onClick={(e) => show(e.currentTarget, index)}
                  onFocus={(e) => {
                    setTab(index);
                    show(e.currentTarget, index);
                  }}
                  onBlur={() => setSelected(null)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setSelected(null);
                      return;
                    }
                    const stride = mode === "Weekly" ? 1 : 7;
                    const delta: Record<string, number> = {
                      ArrowRight: stride,
                      ArrowLeft: -stride,
                      ArrowDown: 1,
                      ArrowUp: -1,
                    };
                    if (
                      delta[e.key] === undefined &&
                      e.key !== "Home" &&
                      e.key !== "End"
                    )
                      return;
                    e.preventDefault();
                    const next =
                      e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? cells.length - 1
                          : index + delta[e.key]!;
                    const target =
                      e.currentTarget.parentElement?.children[
                        Math.max(0, Math.min(cells.length - 1, next))
                      ];
                    if (target instanceof HTMLButtonElement) target.focus();
                  }}
                />
              );
            })}
          </div>
          <div className="token-months">
            {year.months.map((month) => (
              <span key={month.label} style={{ gridColumn: month.week + 1 }}>
                {month.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="token-scale">
        <span>Less</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} data-level={level} />
        ))}
        <span>More</span>
      </div>
      {current && (
        <div
          role="tooltip"
          id="token-map-detail"
          className="token-tooltip"
          style={position}
        >
          <strong>
            {current.start !== current.end && dateLabel(current.start) + " – "}
            {dateLabel(current.end, {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}
          </strong>
          {agents.map((agent) => (
            <div key={agent.id}>
              <span>
                <i className={"token-dot " + agent.id} />
                {agent.name}
              </span>
              <b>{exact.format(current.counts[agent.id])}</b>
            </div>
          ))}
          <div className="token-tooltip-total">
            <span>Total</span>
            <b>{exact.format(sum(current.counts))}</b>
          </div>
        </div>
      )}
    </>
  );
}
