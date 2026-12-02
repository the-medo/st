import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Check, Clock, ListChecks, Pencil, X } from "lucide-react";
import { Dialog } from "./Dialog";
import { agendaDays, type Entry, type Panel, type TaskProject } from "./calendar";

const widgets = {
  calendar: { label: "Calendar", icon: CalendarDays },
  tasks: { label: "Tasks", icon: ListChecks },
  clock: { label: "Clock", icon: Clock },
};
const isWidget = (id: string): id is keyof typeof widgets => Object.hasOwn(widgets, id);
type Props = {
  ids: string[];
  records: Entry[];
  projects?: TaskProject[];
  clock: string;
  online: boolean;
  onSaved: (value: Panel) => void;
};
type Schedule = { title: string; due: string; start: number; end: number; recurrence: object | null };
type Patch =
  | { done: boolean }
  | {
      title: string;
      project_id?: string | null;
      due?: string;
      recurrence?: object | null;
      parse_dates?: boolean;
    };

export function RecordWidgets({ ids, records, projects, clock, online, onSaved }: Props) {
  const days = useMemo(() => agendaDays(records), [records]);
  const tasks = useMemo(
    () => records.filter((r) => r.kind === "task").sort((a, b) => Number(a.done) - Number(b.done)),
    [records],
  );
  const projectMap = useMemo(() => new Map(projects?.map((p) => [p.id, p])), [projects]);
  const projectChoices = useMemo(
    () => [...(projects || [])].sort((a, b) => a.title.localeCompare(b.title)),
    [projects],
  );
  const [selected, setSelected] = useState<Entry | null>(null);
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [rowError, setRowError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [literal, setLiteral] = useState(false);
  const [preview, setPreview] = useState<{
    draft: string;
    schedule: Schedule | null;
    failed?: boolean;
  } | null>(null);
  const backdrop = useRef<HTMLSpanElement>(null);
  const latest = selected && records.find((r) => r.id === selected.id);
  const recognize =
    selected?.kind === "task" &&
    typeof selected.id === "string" &&
    !literal &&
    !!title.trim() &&
    title !== selected.title;
  const schedule = recognize && preview?.draft === title ? preview.schedule : null;
  const ready = !recognize || (preview?.draft === title && !preview.failed);
  const zone = selected?.zone;

  useEffect(() => {
    if (!recognize) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/planner", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ action: "parse_task", args: { title, zone } }),
        });
        if (!response.ok) throw new Error();
        const value = await response.json();
        if (!controller.signal.aborted) setPreview({ draft: title, schedule: value.schedule });
      } catch {
        if (!controller.signal.aborted) setPreview({ draft: title, schedule: null, failed: true });
      }
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [title, recognize, zone]);

  function draft(entry: Entry) {
    setSelected(entry);
    setTitle(entry.title);
    setProjectId(entry.project_id || "");
    setLiteral(false);
    setPreview(null);
    setConflict(false);
    setError("");
  }

  async function update(entry: Entry, patch: Patch) {
    if (saving || !online) return;
    setSaving(true);
    setError("");
    setRowError("");
    setConflict(false);
    try {
      const response = await fetch("/api/records/" + entry.id, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: entry.version ?? 0, ...patch }),
      });
      if (response.status === 409) {
        const current = await fetch("/api/display");
        if (current.ok) onSaved(await current.json());
        setConflict(true);
        throw new Error("This item changed on another screen.");
      }
      if (!response.ok) {
        const message = await response.text();
        throw new Error(
          response.status === 400 && message.length < 300 && !message.includes("<")
            ? message
            : "Could not save. Check the connection and try again.",
        );
      }
      onSaved(await response.json());
      setSelected(null);
    } catch (cause) {
      const message =
        cause instanceof Error && !(cause instanceof TypeError)
          ? cause.message
          : "Connection lost. Try again when connected.";
      if (selected) setError(message);
      else setRowError(message);
    } finally {
      setSaving(false);
    }
  }
  function save() {
    if (!selected || !ready || conflict || !(schedule?.title ?? title).trim()) return;
    void update(selected, {
      title: (schedule?.title ?? title).trim(),
      ...(selected.kind === "task" && typeof selected.id === "string" ? { parse_dates: false } : {}),
      ...(schedule ? { due: schedule.due, recurrence: schedule.recurrence } : {}),
      ...(projects ? { project_id: projectId || null } : {}),
    });
  }

  return (
    <>
      <section
        className={"widgets" + (ids.join(",") === "calendar,tasks" ? " standard" : "")}
        aria-label="Dashboard widgets"
      >
        {ids.map((id, index) => {
          if (!isWidget(id)) return null;
          const { icon: Icon, label } = widgets[id];
          return (
            <article className="widget" key={id + index}>
              <div className="widget-title">
                <span className="widget-icon">
                  <Icon size={19} />
                </span>
                <h2>{label}</h2>
              </div>
              <div className="record-content">
                {id === "calendar" &&
                  (days.length ? (
                    days.map((day) => (
                      <section key={day.key} className="agenda-day" aria-label={day.label}>
                        <h3>{day.label}</h3>
                        <ul>
                          {day.rows.map((row) => (
                            <li key={row.entry.id} className="agenda-row">
                              <div className="when">
                                <time dateTime={row.entry.starts || undefined}>{row.time}</time>
                                {row.zone && <small title={row.entry.zone || undefined}>{row.zone}</small>}
                              </div>
                              <span>{row.entry.title}</span>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))
                  ) : (
                    <p>Nothing scheduled</p>
                  ))}
                {id === "tasks" && (
                  <>
                    {rowError && (
                      <p role="alert" className="record-error">
                        {rowError}
                      </p>
                    )}
                    <ul>
                      {tasks.map((task) => {
                        const project = task.project_id && projectMap.get(task.project_id);
                        return (
                          <li key={task.id} className={"task-row" + (task.done ? " done" : "")}>
                            <button
                              className="toggle"
                              role="checkbox"
                              aria-checked={task.done}
                              aria-label={(task.done ? "Reopen " : "Complete ") + task.title}
                              disabled={!online || saving}
                              onClick={() => update(task, { done: !task.done })}
                            >
                              <span>{task.done && <Check size={14} />}</span>
                            </button>
                            <button
                              className="entry-button"
                              aria-label={"Edit task: " + task.title}
                              disabled={saving}
                              onClick={() => draft(task)}
                            >
                              <span>
                                <span className="task-title">{task.title}</span>
                                {project && (
                                  <small className="task-project">
                                    <i
                                      className="project-dot"
                                      style={{ background: project.color }}
                                      aria-hidden="true"
                                    />
                                    {project.title}
                                  </small>
                                )}
                              </span>
                              <Pencil size={14} />
                            </button>
                          </li>
                        );
                      })}
                      {!tasks.length && <li className="empty">No tasks</li>}
                    </ul>
                  </>
                )}
                {id === "clock" && <p>{clock}</p>}
              </div>
            </article>
          );
        })}
      </section>
      <Dialog
        open={selected !== null}
        onClose={() => setSelected(null)}
        busy={saving}
        className="record-dialog"
        labelledBy="record-heading"
      >
        {selected && (
          <>
            <div className="dialog-head">
              <h2 id="record-heading">Edit task</h2>
              <button
                type="button"
                className="close"
                aria-label="Close"
                disabled={saving}
                onClick={() => setSelected(null)}
              >
                <X size={19} />
              </button>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <label>
                Title
                <span className="marked-title">
                  <span className="title-overlay" aria-hidden="true" ref={backdrop}>
                    {schedule && (
                      <>
                        {title.slice(0, schedule.start)}
                        <mark>{title.slice(schedule.start, schedule.end)}</mark>
                        {title.slice(schedule.end)}
                      </>
                    )}
                  </span>
                  <input
                    required
                    maxLength={4000}
                    value={title}
                    onChange={(event) => {
                      setTitle(event.target.value);
                      setLiteral(false);
                    }}
                    onScroll={(event) => {
                      if (backdrop.current) backdrop.current.scrollLeft = event.currentTarget.scrollLeft;
                    }}
                  />
                </span>
              </label>
              {(schedule || (recognize && preview?.draft === title && preview.failed)) && (
                <div className="schedule-help">
                  <span>
                    {schedule
                      ? (schedule.recurrence ? "Repeats · " : "Scheduled · ") + schedule.due
                      : "Date lookup unavailable"}
                  </span>
                  <button type="button" className="secondary" onClick={() => setLiteral(true)}>
                    Keep words in title
                  </button>
                </div>
              )}
              {selected.kind === "task" && projects && (
                <>
                  <label>
                    Project
                    <select
                      value={projectId}
                      disabled={saving}
                      onChange={(event) => setProjectId(event.target.value)}
                    >
                      <option value="">No project</option>
                      {projectChoices.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.title}
                          {project.visible_on_screen ? "" : " (hidden)"}
                        </option>
                      ))}
                    </select>
                  </label>
                  {projectId && projectMap.get(projectId)?.visible_on_screen === false && (
                    <p className="project-help">This task will be hidden from the screen after saving.</p>
                  )}
                </>
              )}
              {error && (
                <p role="alert" className="record-error">
                  {error}
                </p>
              )}
              {!online && <p className="record-error">Reconnect to save changes.</p>}
              <div className="editor-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={saving}
                  onClick={() => setSelected(null)}
                >
                  Cancel
                </button>
                {conflict && latest ? (
                  <button key="load-latest" type="button" className="primary" onClick={() => draft(latest)}>
                    Load latest
                  </button>
                ) : (
                  <button
                    className="primary"
                    type="submit"
                    disabled={!online || !ready || !(schedule?.title ?? title).trim() || saving || conflict}
                  >
                    Save
                  </button>
                )}
              </div>
            </form>
          </>
        )}
      </Dialog>
    </>
  );
}
