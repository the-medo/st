import "./activity-levels.css";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  activityThresholds,
  activityLevel,
  calendarCells,
  exact,
  sum,
  type CalendarMode,
  type ActivityHover,
  type DateRange,
  type Day,
  type calendar,
} from "./calendar";
import { TokenChart } from "./TokenChart";
import { TokenTooltip } from "./TokenTooltip";

type Year = ReturnType<typeof calendar>;
const modes: CalendarMode[] = ["Daily", "Weekly", "Cumulative"];
type Interaction = {
  hover: ActivityHover | null;
  onInspect: (source: ActivityHover["source"], dates: DateRange | null) => void;
};

export function ActivityMap({ year, today, hover, onInspect, onModeChange }: {
  year: Year; today: string; onModeChange: () => void;
} & Interaction) {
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
              onClick={() => { onModeChange(); setMode(value); }}
            >
              {value}
            </button>
          ))}
        </div>
      </header>
      {mode === "Cumulative" ? (
        <TokenChart key={yearStart} days={days} cumulative highlight={hover?.source !== "cumulative" ? hover : null}
          onInspect={dates => onInspect("cumulative", dates)} />
      ) : (
        <Heatmap key={yearStart + mode} year={year} days={days} mode={mode} hover={hover} onInspect={onInspect} />
      )}
    </section>
  );
}

function Heatmap({ year, days, mode, hover, onInspect }: {
  year: Year; days: Day[]; mode: "Daily" | "Weekly";
} & Interaction) {
  const [selected, setSelected] = useState<{
    index: number;
    button: HTMLButtonElement;
  } | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [tab, setTab] = useState<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const cells = calendarCells(days, year.offset, mode);
  const thresholds = activityThresholds(days.map(sum), mode === "Weekly" ? 7 : 1);
  const focusIndex = Math.min(tab ?? cells.length - 1, cells.length - 1);
  const current = hover?.source === "calendar" && selected ? cells[selected.index] : null;
  function show(button: HTMLButtonElement, index: number) {
    setSelected({ button, index });
    const { start, end } = cells[index]!;
    onInspect("calendar", { start, end });
  }
  function hide() {
    setSelected(null);
    onInspect("calendar", null);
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
      if (e.target !== selected.button) {
        setSelected(null);
        onInspect("calendar", null);
      }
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
  }, [selected, onInspect]);
  useEffect(() => {
    const el = scroll.current;
    const latest = el?.querySelector<HTMLButtonElement>(
      ".token-cell:last-of-type",
    );
    if (el && latest)
      el.scrollLeft =
        latest.offsetLeft - el.clientWidth + latest.offsetWidth + 20;
  }, [days.length]);
  useEffect(() => {
    if (!hover || hover.source === "calendar") return;
    const el = scroll.current;
    const cell = el?.querySelector<HTMLButtonElement>('[data-highlighted="true"]');
    if (!el || !cell) return;
    const viewport = el.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    if (box.left < viewport.left) el.scrollLeft += box.left - viewport.left - 4;
    else if (box.right > viewport.right) el.scrollLeft += box.right - viewport.right + 4;
  }, [hover, mode]);
  const style = { "--weeks": year.weeks } as CSSProperties;
  return (
    <>
      <div className="token-map-scroll" ref={scroll}>
        <div className="token-map-inner" style={style}>
          <div
            className={"token-grid" + (mode === "Weekly" ? " is-weekly" : "")}
            onPointerLeave={(e) => {
              if (e.pointerType !== "touch") hide();
            }}
          >
            {cells.map((cell, index) => {
              const value = sum(cell.counts);
              const level = activityLevel(value, thresholds);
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
                  data-highlighted={!!hover && cell.start <= hover.end && cell.end >= hover.start || undefined}
                  style={{
                    gridColumn: cell.week + 1,
                    gridRow: mode === "Weekly" ? 1 : cell.weekday + 1,
                  }}
                  aria-label={`${range}, ${exact.format(value)} tokens`}
                  aria-describedby={
                    current && selected?.index === index ? "token-map-detail" : undefined
                  }
                  tabIndex={index === focusIndex ? 0 : -1}
                  onPointerEnter={(e) => show(e.currentTarget, index)}
                  onClick={(e) => show(e.currentTarget, index)}
                  onFocus={(e) => {
                    setTab(index);
                    show(e.currentTarget, index);
                  }}
                  onBlur={hide}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      hide();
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
        <TokenTooltip id="token-map-detail" {...current} style={position} />
      )}
    </>
  );
}
