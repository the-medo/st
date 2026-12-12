import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Bot,
  Check,
  CloudRain,
  Cpu,
  Fan,
  Gamepad2,
  LampFloor,
  Package,
  Printer,
  Tv,
  WashingMachine,
  X,
} from "lucide-react";
import { Dialog } from "./Dialog";
import { messages, readHousehold, type Household, type Notice, type Signals } from "./household";
import "./household.css";

const prefsKey = "st-household-options";
const dismissedKey = "st-household-seen";
function saved(key: string) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}
function remember(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Optional for private browsing. */
  }
}

const items = {
  washer: [WashingMachine, "Laundry", "Kitchen"],
  printer: [Printer, "3D printer", "Workroom"],
  agents: [Cpu, "Agents", "Workroom"],
  lights: [LampFloor, "Floor lamp", "Reading room"],
  purifier: [Fan, "Purifier", "Greenhouse"],
  movie: [Tv, "Cinema", "Reading room"],
  game: [Gamepad2, "Gaming", "Reading room"],
  parcel: [Package, "Parcel", "Front drive"],
  rain: [CloudRain, "Rain", "Outdoors"],
} as const;
const sourceNames = Object.keys(items) as (keyof typeof items)[];
function reading(key: keyof Signals, value: Signals[keyof Signals]) {
  if (key === "rain") return value ? "Raining" : "Dry";
  if (key === "movie" || key === "game") return value ? "Playing" : "Idle";
  if (key === "agents") return value ? "Working" : "Idle";
  if (Array.isArray(value)) return value.filter((v) => v?.[3]).length + " lit";
  if (typeof value === "boolean") return value ? "Active" : "Off";
  if (value === "busy") return "Running";
  return value && value[0].toUpperCase() + value.slice(1);
}

export function useHousehold(enabled = true) {
  const [prefs, setPrefs] = useState(() => {
    const value = saved(prefsKey);
    return { visits: value?.visits !== false, alerts: value?.alerts !== false };
  });
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const [world, setWorld] = useState<Household>();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [seen, setSeen] = useState<Partial<Record<Notice["kind"], number>>>(() => {
    const value = saved(dismissedKey);
    return value && typeof value === "object" ? value : {};
  });
  const [now, setNow] = useState(() => Date.now() / 1000);
  const sampled = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false,
      timer: ReturnType<typeof setTimeout>;
    let controller: AbortController;
    async function poll() {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch("/api/household", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (cancelled) return;
        const time = Date.now() / 1000;
        const live = Number.isFinite(value?.sampledAt) && Math.abs(time - value.sampledAt) <= 45;
        const next = live ? readHousehold(value) : undefined;
        sampled.current = next ? value.sampledAt : 0;
        setWorld((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
        const events =
          next && Array.isArray(value.notices)
            ? value.notices.filter(
                (entry: Notice) =>
                  entry &&
                  Object.hasOwn(messages, entry.kind) &&
                  Number.isFinite(entry.at) &&
                  entry.at <= time + 5 &&
                  entry.at > time - 900,
              )
            : [];
        setNotices(events);
      } catch {
        // A momentary loss should not interrupt a walk. Expiry below still runs offline.
      } finally {
        clearTimeout(timeout);
        if (!cancelled) timer = setTimeout(poll, 5000);
      }
    }
    function tick() {
      const time = Date.now() / 1000;
      setNow(time);
      if (sampled.current && Math.abs(time - sampled.current) > 45) {
        sampled.current = 0;
        setWorld(undefined);
        setNotices([]);
      }
    }
    const clock = setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    void poll();
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      clearInterval(clock);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [enabled]);

  const notice = prefs.alerts && notices.find((n) => n.at > (seen[n.kind] ?? 0) && n.at > now - 60);
  function dismiss(events: Notice[]) {
    const next = { ...seen };
    for (const event of events) next[event.kind] = Math.max(next[event.kind] ?? 0, event.at);
    setSeen(next);
    remember(dismissedKey, next);
  }
  function toggle(key: keyof typeof prefs) {
    const next = { ...prefs, [key]: !prefs[key] };
    setPrefs(next);
    remember(prefsKey, next);
    if (key === "alerts") dismiss(notices);
  }
  const sources = sourceNames.filter((key) => world?.signals[key] !== undefined);
  const panel = (
    <>
      {notice && !open && (
        <div className="house-notice" role="status">
          <button onClick={show}>
            <Bell size={18} />
            {messages[notice.kind]}
          </button>
          <button aria-label="Dismiss household alert" onClick={() => dismiss([notice])}>
            <Check size={18} />
          </button>
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        labelledBy="household-title"
        className="household-panel"
        dismissOnBackdrop
      >
        <header>
          <Bot size={24} />
          <h2 id="household-title">Around the house</h2>
          <button aria-label="Close household" onClick={() => setOpen(false)}>
            <X size={21} />
          </button>
        </header>
        <div className="house-options">
          {(["visits", "alerts"] as const).map((key) => (
            <button key={key} role="switch" aria-checked={prefs[key]} onClick={() => toggle(key)}>
              {key === "visits" ? "Mirror activity" : "Show alerts"}
              <span />
            </button>
          ))}
        </div>
        <p>These settings apply to this screen.</p>
        {notices.length > 0 && (
          <section aria-label="Recent alerts">
            {notices
              .slice()
              .reverse()
              .map((n) => (
                <div className="house-event" key={n.kind + n.at}>
                  <Bell size={16} />
                  {messages[n.kind]}
                  <time>
                    {new Date(n.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </time>
                </div>
              ))}
          </section>
        )}
        {sources.length === 0 && <p>No fresh readings. S.T. is following his usual routine.</p>}
        <section className="house-readings" aria-label="Live readings">
          {sources.map((key) => {
            const [Icon, title, room] = items[key];
            const value = world!.signals[key];
            const active = Array.isArray(value)
              ? value.some((light) => light?.[3])
              : value === true || value === "busy";
            return (
              <div key={key} data-active={active}>
                <Icon size={20} />
                <span>
                  {title}
                  <small>{room}</small>
                </span>
                <strong>{reading(key, value)}</strong>
              </div>
            );
          })}
        </section>
        {world?.signals.openMeteo && <p>Weather data by Open-Meteo</p>}
      </Dialog>
    </>
  );
  return { panel, world: prefs.visits ? world : undefined, show };
}
