import { useRef, useState, type CSSProperties } from "react";
import { Check, Pencil, Plus, X } from "lucide-react";
import { Dialog } from "./Dialog";
import type { TaskProject } from "./calendar";

const colors = [
  ["Blue", "#8aa7ff"],
  ["Purple", "#bd9bff"],
  ["Pink", "#f18bb6"],
  ["Coral", "#f49a82"],
  ["Gold", "#dfb958"],
  ["Green", "#8fbc79"],
  ["Teal", "#6bc4bb"],
  ["Slate", "#a4acb8"],
];

type Props = {
  open: boolean;
  onClose: () => void;
  projects: TaskProject[];
  online: boolean;
  onSaved: (project: TaskProject) => void;
  refresh: () => Promise<void>;
};

export function ProjectManager({ open, onClose, projects, online, onSaved, refresh }: Props) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<TaskProject | null>(null);
  const [title, setTitle] = useState("");
  const [color, setColor] = useState(colors[0][1]);
  const [visible, setVisible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const pending = useRef<{ payload: string; key: string } | null>(null);
  const sorted = [...projects].sort((a, b) => a.title.localeCompare(b.title));
  const latest = projects.find((p) => p.id === selected?.id);

  function edit(project: TaskProject | null) {
    setSelected(project);
    setTitle(project?.title || "");
    setColor(project?.color || colors[0][1]);
    setVisible(project?.visible_on_screen !== false);
    setEditing(true);
    setDeleting(false);
    setConflict(false);
    setError("");
  }

  async function mutate(action: "save" | "delete", args: Record<string, unknown>) {
    if (busy || !online) return false;
    setBusy(true);
    setError("");
    setConflict(false);
    const payload = JSON.stringify({ action, args });
    // A retry after a lost response must reuse the original project's creation key.
    if (pending.current?.payload !== payload) pending.current = { payload, key: crypto.randomUUID() };
    try {
      const response = await fetch("/api/planner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, args, idempotency_key: pending.current.key }),
      });
      if (response.status === 409) {
        setConflict(true);
        await refresh();
        throw new Error(
          editing
            ? "This project changed on another screen. Load the latest version before saving."
            : "This project changed on another screen. Review its current setting and try again.",
        );
      }
      if (!response.ok) {
        const message = await response.text();
        throw new Error(
          response.status === 400 && message.length < 300 && !message.includes("<")
            ? message
            : "Could not save this project. Check the connection and try again.",
        );
      }
      onSaved(await response.json());
      pending.current = null;
      await refresh();
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error && !(cause instanceof TypeError)
          ? cause.message
          : "Connection lost. Try again when connected.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (conflict || deleting || !title.trim()) return;
    if (
      await mutate("save", {
        kind: "project",
        title: title.trim(),
        color,
        visible_on_screen: visible,
        ...(selected ? { id: selected.id, version: selected.version } : {}),
      })
    )
      setEditing(false);
  }
  async function remove() {
    if (selected && (await mutate("delete", { id: selected.id, version: selected.version })))
      setEditing(false);
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      labelledBy="projects-heading"
      className="record-dialog project-dialog"
    >
      <div className="dialog-head">
        <h2 id="projects-heading">{editing ? (selected ? "Edit project" : "New project") : "Projects"}</h2>
        <button type="button" className="close" aria-label="Close projects" disabled={busy} onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            Project name
            <input
              required
              maxLength={4000}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              disabled={busy}
            />
          </label>
          <fieldset className="project-colors" disabled={busy}>
            <legend>Color</legend>
            <div className="color-options">
              {colors.map(([name, value]) => (
                <button
                  key={value}
                  type="button"
                  className="color-option"
                  aria-label={name}
                  aria-pressed={color === value}
                  style={{ "--project-color": value } as CSSProperties}
                  onClick={() => setColor(value)}
                >
                  <span>{color === value && <Check size={18} />}</span>
                </button>
              ))}
              <label className="custom-color">
                Custom
                <input
                  type="color"
                  aria-label="Custom project color"
                  value={color}
                  onChange={(event) => setColor(event.target.value)}
                />
              </label>
            </div>
          </fieldset>
          <label className="visibility-choice">
            <input
              type="checkbox"
              checked={visible}
              onChange={(event) => setVisible(event.target.checked)}
              disabled={busy}
            />
            <span>
              Show on screen<small>Include this project's tasks on the dashboard.</small>
            </span>
          </label>
          {error && (
            <p className="record-error" role="alert">
              {error}
            </p>
          )}
          {deleting ? (
            <>
              <p className="record-error">Delete this project? Move or remove its tasks first.</p>
              <div className="editor-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setDeleting(false)}
                >
                  Keep project
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!online || busy || conflict}
                  onClick={remove}
                >
                  Delete
                </button>
              </div>
            </>
          ) : (
            <div className="editor-actions">
              {selected && (
                <button
                  type="button"
                  className="secondary delete-project"
                  disabled={!online || busy}
                  onClick={() => setDeleting(true)}
                >
                  Delete project
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setError("");
                }}
              >
                Back
              </button>
              {conflict && latest ? (
                <button key="load-latest" type="button" className="primary" onClick={() => edit(latest)}>
                  Load latest
                </button>
              ) : (
                <button
                  type="submit"
                  className="primary"
                  disabled={!online || busy || !title.trim() || conflict}
                >
                  {busy ? "Saving…" : "Save project"}
                </button>
              )}
            </div>
          )}
        </form>
      ) : (
        <>
          <p className="project-help">Choose which projects appear on your screen.</p>
          <ul className="project-list">
            {sorted.map((project) => (
              <li key={project.id}>
                <button
                  className="project-edit"
                  aria-label={"Edit project: " + project.title}
                  disabled={busy}
                  onClick={() => edit(project)}
                >
                  <i className="project-dot" style={{ background: project.color }} aria-hidden="true" />
                  <span>
                    {project.title}
                    <small>{project.visible_on_screen ? "On screen" : "Hidden from screen"}</small>
                  </span>
                  <Pencil size={16} />
                </button>
                <button
                  className="project-switch"
                  role="switch"
                  aria-checked={project.visible_on_screen}
                  aria-label={"Show " + project.title + " on screen"}
                  disabled={!online || busy}
                  onClick={() =>
                    mutate("save", {
                      id: project.id,
                      version: project.version,
                      visible_on_screen: !project.visible_on_screen,
                    })
                  }
                >
                  <span aria-hidden="true" />
                </button>
              </li>
            ))}
            {!sorted.length && (
              <li className="project-empty">No projects yet. Add one to organize your tasks.</li>
            )}
          </ul>
          <p className="project-help">Tasks without a project stay visible.</p>
          {error && (
            <p className="record-error" role="alert">
              {error}
            </p>
          )}
          <div className="editor-actions">
            <button type="button" className="primary" disabled={!online || busy} onClick={() => edit(null)}>
              <Plus size={18} />
              New project
            </button>
          </div>
        </>
      )}
      {!online && (
        <p className="record-error" role="status">
          Reconnect to manage projects.
        </p>
      )}
    </Dialog>
  );
}
