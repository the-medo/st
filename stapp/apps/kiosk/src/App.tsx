import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Check, ChevronDown, Clock, Folder, House, Images, LayoutGrid, MessageSquare, X } from "lucide-react";
import { Dialog } from "./Dialog";
import { ClockScene } from "./Scene";
import { useHousehold } from "./HouseholdPanel";
import { DroidHouse } from "./DroidHouse";
import { Gallery } from "./Gallery";
import { defaultHouse, type HouseSettings } from "./propertyProtocol";
import { RecordWidgets } from "./RecordWidgets";
import { ProjectManager } from "./ProjectManager";
import type { Panel, TaskProject } from "./calendar";
import { themes, findTheme, type Theme } from "./themes";
import seamLight from "./assets/brand/st-logo-light.svg";
import seamDark from "./assets/brand/st-logo-dark.svg";

type Menu = "themes" | "views" | "reply" | "projects";
const hm = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const date = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" });
const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" });
const storageKey = "stapp-panel";
const initialPanel: Panel = {
  view: "home",
  revision: 0,
  spec: { kind: "dashboard", widgets: ["calendar", "tasks"] },
  records: [],
  views: ["home", "clock", "gallery", "robot"],
};
const viewLabel = (view: string) =>
  view === "home" ? "Home" : view === "clock" ? "3D clock" : view === "robot" ? "Robot" : view === "gallery" ? "Gallery" : view.replaceAll(/[-_]/g, " ");

function readPanel(): Panel {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (stored?.spec && Array.isArray(stored.records) && Array.isArray(stored.views)) return stored;
  } catch {
    /* Storage can be disabled. */
  }
  return initialPanel;
}

function Dashboard({
  panel,
  online,
  connected,
  onSaved,
}: {
  panel: Panel;
  online: boolean;
  connected: boolean;
  onSaved: (panel: Panel) => void;
}) {
  const [now, setNow] = useState(() => new Date());
  // The dashboard displays minutes. Wake at the next minute even after a suspended tab resumes.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const current = new Date();
      setNow(current);
      clearTimeout(timer);
      timer = setTimeout(tick, 60000 - (current.getTime() % 60000));
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return (
    <section className="dashboard" aria-label={viewLabel(panel.view)}>
      <header className="landscape" style={{ backgroundImage: "url(" + findTheme(panel.theme).image + ")" }}>
        <div className="clock-face">
          <time className="digits" dateTime={now.toISOString()} aria-label={hm.format(now)}>
            {hm.formatToParts(now).map((part, index) => (
              <span key={index} className={part.type === "literal" ? "separator" : undefined}>
                {part.value}
              </span>
            ))}
          </time>
          <div className="date-block">
            <div className="date-line">{date.format(now)}</div>
            <span className="time-label">
              {zone.formatToParts(now).find((part) => part.type === "timeZoneName")?.value}
            </span>
          </div>
        </div>
        <Connection online={online} connected={connected} />
      </header>
      {panel.planner_status === "unavailable" && (
        <p role="status">Calendar and tasks are temporarily unavailable. Showing the last saved view.</p>
      )}
      <RecordWidgets
        ids={panel.spec.widgets || []}
        records={panel.records}
        projects={panel.task_projects}
        clock={hm.format(now)}
        online={online && panel.planner_status !== "unavailable"}
        onSaved={onSaved}
      />
    </section>
  );
}

function Connection({ online, connected }: { online: boolean; connected: boolean }) {
  return (
    <span className={"connection" + (online ? " online" : "")}>
      <i />
      {online ? "Connected" : connected ? "Reconnecting" : "Offline"}
    </span>
  );
}

export default function App() {
  const [panel, setPanel] = useState(readPanel);
  const [online, setOnline] = useState(false);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [menu, setMenu] = useState<Menu | null>(null);
  const lastRevision = useRef(-1);
  const pendingHouseEdit = useRef(Promise.resolve());
  const theme = findTheme(panel.theme);
  const seam = theme.id === "dune" ? seamLight : seamDark;

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(panel));
    } catch {
      /* The live panel still works without storage. */
    }
  }, [panel]);
  const apply = useCallback((value: Panel) => {
    if (value.revision < lastRevision.current) return;
    lastRevision.current = value.revision;
    setPanel(value);
    setOnline(true);
    setConnected(true);
    setNotice("");
  }, []);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch("/api/display", { signal });
        if (response.status === 401) setNotice("Open the private faceplate address to connect.");
        if (response.ok) apply(await response.json());
      } catch {
        /* Keep the last confirmed state while reconnecting. */
      }
    },
    [apply],
  );
  useEffect(() => {
    const controller = new AbortController();
    const events = new EventSource("/api/events?attention=true");
    events.onmessage = (event) => apply(JSON.parse(event.data));
    events.addEventListener("attention", event => {
      const until = Number((event as MessageEvent).data);
      if (Number.isFinite(until)) setPanel(previous => ({...previous, listeningUntil:until}));
    });
    events.onerror = () => setOnline(false);
    void refresh(controller.signal);
    return () => {
      controller.abort();
      events.close();
    };
  }, [apply, refresh]);

  function projectSaved(project: TaskProject) {
    setPanel((current) => {
      const projects = (current.task_projects || []).filter((p) => p.id !== project.id);
      if (!project.deleted) projects.push(project);
      return {
        ...current,
        task_projects: projects,
        records: current.records.filter(
          (r) =>
            r.kind !== "task" ||
            r.project_id !== project.id ||
            (!project.deleted && project.visible_on_screen),
        ),
      };
    });
  }
  async function saveDisplay(selection: { name: string } | { theme: string } | { house: Partial<HouseSettings> }) {
    const response = await fetch("/api/display", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(selection),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (result.spec) apply(result);
    else {
      const updated = await fetch("/api/display");
      if (!updated.ok) throw new Error();
      apply(await updated.json());
    }
  }
  async function change(selection: { name: string } | { theme: string }) {
    if (busy) return;
    setBusy(true);
    try {
      await saveDisplay(selection);
      setMenu(null);
    } catch {
      setNotice("Display change could not be saved.");
    } finally {
      setBusy(false);
    }
  }
  function chooseHouse(patch: Partial<HouseSettings>) {
    if (!online) {
      setPanel(current => ({...current, house:{...defaultHouse,...current.house,...patch}}));
      setNotice("Previewing the house offline.");
      return;
    }
    // Keep rapid taps in order. The server merges individual camera and lighting fields.
    pendingHouseEdit.current = pendingHouseEdit.current.then(() => saveDisplay({house:patch}))
      .catch(() => setNotice("House change could not be saved."));
  }
  function chooseTheme(choice: Theme) {
    if (online) {
      void change({ theme: choice.id });
      return;
    }
    setPanel((current) => ({ ...current, theme: choice.id }));
    setNotice("Previewing theme offline.");
    setMenu(null);
  }
  const household = useHousehold();
  const [, expireAttention] = useState(0);
  const now = Date.now();
  const listening = (panel.listeningUntil ?? 0) > now;
  const delivery = (panel.deliveryUntil ?? 0) > now;
  useEffect(() => {
    const pending = [panel.listeningUntil, panel.deliveryUntil].filter((t): t is number => !!t && t > Date.now());
    if (!pending.length) return;
    const timer = setTimeout(() => expireAttention(n => n + 1), Math.max(0, Math.min(...pending) - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [panel.listeningUntil, panel.deliveryUntil, listening, delivery]);
  useEffect(() => {
    if (listening) document.getElementById("faceplate-toolbar")?.hidePopover();
  }, [listening]);
  if ((listening || delivery) && panel.spec.model !== "robot") {
    return <main className="shell"><div className="console scene-layout"><section className="stage">
      <DroidHouse household={household.world} onHousehold={household.show} listening={listening} settings={panel.house ?? defaultHouse} onChange={chooseHouse} />
    </section></div></main>;
  }
  const dashboard = panel.spec.kind === "dashboard";
  const scene = panel.spec.kind === "scene";
  const gallery = panel.spec.kind === "gallery";
  const fullScreen = scene || gallery;
  const model = panel.spec.model === "robot" ? "robot" : "clock";
  return (
    <main className="shell" data-theme={theme.id}>
      {!listening && !delivery && household.panel}
      <div className={"console" + (dashboard ? " dash-layout" : fullScreen ? " scene-layout" : "")}>
        {!dashboard && !fullScreen && (
          <header className="masthead">
            <div className="identity">
              <img className="brand-mark" src={seam} width="36" height="36" alt="S.T." />
              <span className="divider" />
              <span>Faceplate</span>
            </div>
            <Connection online={online} connected={connected} />
          </header>
        )}
        {dashboard && <Dashboard panel={panel} online={online} connected={connected} onSaved={apply} />}
        {gallery && <Gallery />}
        {scene && (
          <section className="stage" aria-label={model === "robot" ? "3D robot" : "3D clock"}>
            {model === "robot"
              ? <DroidHouse household={household.world} onHousehold={household.show} listening={listening} settings={panel.house ?? defaultHouse} onChange={chooseHouse}
                  onControls={() => !listening && document.getElementById("faceplate-toolbar")?.showPopover()} />
              : <ClockScene theme={theme} />}
            <button
              className={model === "robot" ? "scene-controls-toggle frame-controls-toggle" : "scene-controls-toggle"}
              aria-label="Faceplate controls"
              popoverTarget="faceplate-toolbar"
            />
          </section>
        )}
        {panel.spec.kind === "photo" && (
          <section className="stage">
            <img src={"/api/asset/photo/" + panel.spec.asset} alt={viewLabel(panel.view)} />
          </section>
        )}
        {panel.spec.kind === "app" && (
          <iframe
            className="stage"
            sandbox="allow-scripts"
            src={"/api/asset/app/" + panel.spec.asset}
            title={viewLabel(panel.view)}
          />
        )}
        <footer key={fullScreen ? panel.view : "navigation"} className="toolbar" id="faceplate-toolbar" popover={fullScreen ? "auto" : undefined}>
          <nav aria-label="Faceplate navigation">
            <button
              className={"nav-button" + (panel.view === "home" ? " active" : "")}
              aria-current={panel.view === "home" ? "page" : undefined}
              disabled={busy}
              onClick={() => change({ name: "home" })}
            >
              <img className="home-mark" src={seam} width="22" height="22" alt="" />
              Home
            </button>
            <button
              className={"nav-button" + (panel.view !== "home" ? " active" : "")}
              aria-haspopup="dialog"
              onClick={() => setMenu("views")}
            >
              <LayoutGrid size={19} />
              Views
            </button>
            {panel.task_projects && (
              <button
                className="nav-button"
                aria-haspopup="dialog"
                onClick={() => {
                  setMenu("projects");
                  void refresh();
                }}
              >
                <Folder size={19} />
                Projects
              </button>
            )}
          </nav>
          <div className="delivery" aria-live="polite">
            {(notice || panel.room_reply) && (
              <button aria-label="Read latest message" onClick={() => setMenu("reply")}>
                <MessageSquare size={19} />
                <span>{notice || panel.room_reply}</span>
              </button>
            )}
          </div>
          <button
            className="theme-switch"
            aria-label={"Themes, current theme: " + theme.label}
            aria-haspopup="dialog"
            onClick={() => setMenu("themes")}
          >
            <span
              className="swatch"
              aria-hidden="true"
              style={{ backgroundImage: "url(" + theme.image + ")" }}
            />
            <span>{theme.label}</span>
            <ChevronDown size={15} />
          </button>
        </footer>
      </div>
      <Dialog
        open={!listening && menu !== null && menu !== "projects"}
        onClose={() => setMenu(null)}
        labelledBy="dialog-title"
        dismissOnBackdrop
      >
        <div className="dialog-head">
          <h2 id="dialog-title">
            {menu === "themes" ? "Themes" : menu === "views" ? "Views" : "Latest message"}
          </h2>
          <button className="close" aria-label="Close" onClick={() => setMenu(null)}>
            <X size={19} />
          </button>
        </div>
        {menu === "themes" && (
          <div className="theme-grid">
            {themes.map((choice) => (
              <button
                key={choice.id}
                className="theme-tile"
                style={{ backgroundImage: "url(" + choice.image + ")" }}
                aria-pressed={choice.id === theme.id}
                disabled={busy}
                onClick={() => chooseTheme(choice)}
              >
                <span>{choice.label}</span>
                {choice.id === theme.id && (
                  <i>
                    <Check size={16} />
                  </i>
                )}
              </button>
            ))}
          </div>
        )}
        {menu === "views" && (
          <div className="view-list">
            {panel.views.map((name) => {
              const Icon = name === "home" ? House : name === "clock" ? Clock : name === "robot" ? Bot : name === "gallery" ? Images : LayoutGrid;
              return (
                <button
                  key={name}
                  className="view-choice"
                  aria-pressed={panel.view === name}
                  disabled={busy}
                  onClick={() => change({ name })}
                >
                  <Icon size={19} />
                  <span>{viewLabel(name)}</span>
                  {name === panel.view && <Check size={19} />}
                </button>
              );
            })}
          </div>
        )}
        {menu === "reply" ? (
          <p className="message">{notice || panel.room_reply}</p>
        ) : (
          notice && (
            <p role="status" className="message">
              {notice}
            </p>
          )
        )}
      </Dialog>
      <ProjectManager
        open={!listening && menu === "projects"}
        onClose={() => setMenu(null)}
        projects={panel.task_projects || []}
        online={online && panel.planner_status === "ok"}
        onSaved={projectSaved}
        refresh={refresh}
      />
    </main>
  );
}
