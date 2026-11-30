import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  Book,
  ChevronDown,
  ChevronRight,
  FileText,
  FolderPlus,
  NotebookPen,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  createNote,
  createNotebook,
  deleteNotebook,
  emptyTrash,
  fetchNote,
  fetchNotes,
  fetchSidebar,
  renameNotebook,
} from "./api";
import { NoteEditor } from "./NoteEditor";
import type {
  NoteDetail,
  NoteSummary,
  NotesSort,
  NotesView,
  SidebarData,
} from "./types";
import "./notes.css";

function formatShortDate(unix: number): string {
  if (!unix) return "";
  const d = new Date(unix * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function renderHighlightedSnippet(snippet: string) {
  if (!snippet.includes("[[H]]")) return snippet;
  const parts = snippet.split(/(\[\[H\]\][\s\S]*?\[\[\/H\]\])/g);
  return parts.map((part, i) => {
    if (part.startsWith("[[H]]") && part.endsWith("[[/H]]")) {
      return <mark key={i}>{part.slice(5, -6)}</mark>;
    }
    return <span key={i}>{part}</span>;
  });
}

export function Notes({
  active,
  workmode,
}: {
  active: boolean;
  workmode: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();

  const [sidebar, setSidebar] = useState<SidebarData | null>(null);
  const [view, setView] = useState<NotesView>({ kind: "all" });
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [sort, setSort] = useState<NotesSort>("updated_desc");
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState("");

  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const m = /^\/notes\/(\d+)/.exec(location.pathname);
    return m ? Number(m[1]) : null;
  });
  const [selectedNote, setSelectedNote] = useState<NoteDetail | null>(null);
  const [loadingNote, setLoadingNote] = useState(false);
  const [noteError, setNoteError] = useState("");

  const [notebooksOpen, setNotebooksOpen] = useState(true);
  const [tagsOpen, setTagsOpen] = useState(true);
  const [tagFilter, setTagFilter] = useState("");
  const [creatingNb, setCreatingNb] = useState(false);
  const [newNbName, setNewNbName] = useState("");
  const [mobilePane, setMobilePane] = useState<"list" | "editor">("list");

  // Debounce search query
  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput.trim()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Sync route /notes/:id -> selectedId
  useEffect(() => {
    const m = /^\/notes\/(\d+)/.exec(location.pathname);
    if (m) {
      const id = Number(m[1]);
      setSelectedId((prev) => (prev === id ? prev : id));
    }
  }, [location.pathname]);

  const loadSidebar = useCallback(async () => {
    try {
      const data = await fetchSidebar();
      setSidebar(data);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Could not load notebooks",
      );
    }
  }, []);

  const loadList = useCallback(
    async (appendOffset = 0) => {
      setLoadingList(true);
      setListError("");
      try {
        const res = await fetchNotes({
          notebook_id:
            view.kind === "notebook" ? view.notebookId : undefined,
          tag: view.kind === "tag" ? view.tag : undefined,
          pinned: view.kind === "pinned" ? true : undefined,
          trashed: view.kind === "trash" ? true : undefined,
          q: searchQuery || undefined,
          sort,
          limit: 100,
          offset: appendOffset,
        });
        setTotal(res.total);
        if (appendOffset > 0) {
          setNotes((prev) => [...prev, ...res.notes]);
        } else {
          setNotes(res.notes);
          setSelectedId((current) => {
            if (current !== null) return current;
            return res.notes[0]?.id ?? null;
          });
        }
      } catch (err) {
        setListError(
          err instanceof Error ? err.message : "Could not load notes",
        );
      } finally {
        setLoadingList(false);
      }
    },
    [view, searchQuery, sort],
  );

  const loadSelectedNote = useCallback(async (id: number) => {
    setLoadingNote(true);
    setNoteError("");
    try {
      const detail = await fetchNote(id);
      setSelectedNote(detail);
    } catch (err) {
      setSelectedNote(null);
      setNoteError(err instanceof Error ? err.message : "Could not open note");
    } finally {
      setLoadingNote(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void loadSidebar();
  }, [active, loadSidebar]);

  useEffect(() => {
    if (!active) return;
    void loadList(0);
  }, [active, loadList]);

  useEffect(() => {
    if (!active) return;
    if (selectedId === null) {
      setSelectedNote(null);
      return;
    }
    void loadSelectedNote(selectedId);
  }, [active, selectedId, loadSelectedNote]);

  const selectNote = (id: number) => {
    setSelectedId(id);
    setMobilePane("editor");
    const nextPath = `/notes/${id}${location.search}`;
    if (location.pathname !== `/notes/${id}`) {
      navigate(nextPath, { replace: true });
    }
  };

  const handleNewNote = async () => {
    try {
      const notebookId =
        view.kind === "notebook" ? view.notebookId : undefined;
      const tags = view.kind === "tag" ? [view.tag] : undefined;
      const created = await createNote({
        title: "Untitled note",
        notebook_id: notebookId,
        tags,
        is_pinned: view.kind === "pinned" ? true : undefined,
      });
      if (view.kind === "trash") {
        setView({ kind: "all" });
      }
      setSelectedId(created.id);
      setSelectedNote(created);
      setMobilePane("editor");
      navigate(`/notes/${created.id}${location.search}`, { replace: true });
      await Promise.all([loadSidebar(), loadList(0)]);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Could not create note",
      );
    }
  };

  const handleNoteUpdated = useCallback(
    (updated: NoteDetail) => {
      setSelectedNote(updated);
      setNotes((prev) =>
        prev.map((n) =>
          n.id === updated.id
            ? {
                ...n,
                title: updated.title,
                notebook_id: updated.notebook_id,
                notebook_name: updated.notebook_name,
                tags: updated.tags,
                is_pinned: updated.is_pinned,
                is_trashed: updated.is_trashed,
                updated_at: updated.updated_at,
                version: updated.version,
                snippet: updated.content_text.slice(0, 160),
                attachment_count: updated.attachments.length,
                pdf_count: updated.attachments.filter(
                  (a) => a.mime === "application/pdf",
                ).length,
              }
            : n,
        ),
      );
      void loadSidebar();
    },
    [loadSidebar],
  );

  const handleNoteDeleted = useCallback(
    (deletedId: number) => {
      setNotes((prev) => {
        const remaining = prev.filter((n) => n.id !== deletedId);
        const nextId = remaining[0]?.id ?? null;
        setSelectedId(nextId);
        if (nextId === null) {
          setSelectedNote(null);
          setMobilePane("list");
          navigate(`/notes${location.search}`, { replace: true });
        } else {
          navigate(`/notes/${nextId}${location.search}`, { replace: true });
        }
        return remaining;
      });
      setTotal((t) => Math.max(0, t - 1));
      void loadSidebar();
    },
    [loadSidebar, location.search, navigate],
  );

  const handleCreateNotebook = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newNbName.trim();
    if (!trimmed) return;
    try {
      const nb = await createNotebook(trimmed);
      setNewNbName("");
      setCreatingNb(false);
      await loadSidebar();
      setView({ kind: "notebook", notebookId: nb.id });
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Could not create notebook",
      );
    }
  };

  const handleRenameNotebook = async (id: number, current: string) => {
    const next = prompt("Rename notebook:", current);
    if (!next || next.trim() === current) return;
    try {
      await renameNotebook(id, next.trim());
      await Promise.all([loadSidebar(), loadList(0)]);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Could not rename notebook",
      );
    }
  };

  const handleDeleteNotebook = async (id: number, name: string, count: number) => {
    if (count > 0) {
      const fallback = sidebar?.notebooks.find((n) => n.id !== id);
      if (!fallback) {
        alert("Cannot delete the only notebook while it still contains notes.");
        return;
      }
      if (
        !confirm(
          `Delete notebook "${name}" and move its ${count} note(s) to "${fallback.name}"?`,
        )
      )
        return;
      try {
        await deleteNotebook(id, fallback.id);
        if (view.kind === "notebook" && view.notebookId === id) {
          setView({ kind: "all" });
        }
        await Promise.all([loadSidebar(), loadList(0)]);
      } catch (err) {
        setListError(err instanceof Error ? err.message : "Delete failed");
      }
      return;
    }
    if (!confirm(`Delete empty notebook "${name}"?`)) return;
    try {
      await deleteNotebook(id);
      if (view.kind === "notebook" && view.notebookId === id) {
        setView({ kind: "all" });
      }
      await loadSidebar();
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleEmptyTrash = async () => {
    if (!confirm("Permanently delete all notes in Trash and their attachments?"))
      return;
    try {
      await emptyTrash();
      setSelectedId(null);
      setSelectedNote(null);
      await Promise.all([loadSidebar(), loadList(0)]);
    } catch (err) {
      setListError(err instanceof Error ? err.message : "Empty trash failed");
    }
  };

  const filteredTags = useMemo(() => {
    const all = sidebar?.tags ?? [];
    const q = tagFilter.trim().toLowerCase();
    if (!q) return all;
    return all.filter((t) => t.name.toLowerCase().includes(q));
  }, [sidebar?.tags, tagFilter]);

  const viewTitle = useMemo(() => {
    if (searchQuery) return `Search: "${searchQuery}"`;
    switch (view.kind) {
      case "all":
        return "All Notes";
      case "pinned":
        return "Pinned";
      case "trash":
        return "Trash";
      case "notebook":
        return (
          sidebar?.notebooks.find((n) => n.id === view.notebookId)?.name ??
          "Notebook"
        );
      case "tag":
        return `#${view.tag}`;
    }
  }, [view, searchQuery, sidebar?.notebooks]);

  return (
    <section
      hidden={!active}
      className="st-notes-section"
      aria-label="Notes"
    >
      <div
        className={`st-notes-root mobile-${mobilePane}`}
        data-workmode={workmode}
      >
        {/* Pane 1: Evernote-style left sidebar */}
        <aside className="notes-sidebar" aria-label="Notes navigation">
          <div className="notes-sidebar-top">
            <button
              type="button"
              className="notes-new-btn"
              onClick={() => void handleNewNote()}
            >
              <Plus size={16} />
              <span>New Note</span>
            </button>
          </div>

          <div className="notes-sidebar-scroll">
            <nav className="notes-nav-group" aria-label="Views">
              <button
                type="button"
                className={`notes-nav-item ${view.kind === "all" ? "active" : ""}`}
                onClick={() => {
                  setView({ kind: "all" });
                  setMobilePane("list");
                }}
              >
                <NotebookPen size={15} />
                <span className="notes-nav-label">All Notes</span>
                <span className="notes-nav-count">
                  {sidebar?.counts.all ?? 0}
                </span>
              </button>
              <button
                type="button"
                className={`notes-nav-item ${view.kind === "pinned" ? "active" : ""}`}
                onClick={() => {
                  setView({ kind: "pinned" });
                  setMobilePane("list");
                }}
              >
                <Pin size={15} />
                <span className="notes-nav-label">Pinned</span>
                <span className="notes-nav-count">
                  {sidebar?.counts.pinned ?? 0}
                </span>
              </button>
              <button
                type="button"
                className={`notes-nav-item ${view.kind === "trash" ? "active" : ""}`}
                onClick={() => {
                  setView({ kind: "trash" });
                  setMobilePane("list");
                }}
              >
                <Trash2 size={15} />
                <span className="notes-nav-label">Trash</span>
                <span className="notes-nav-count">
                  {sidebar?.counts.trashed ?? 0}
                </span>
              </button>
            </nav>

            {/* Notebooks */}
            <div className="notes-section-block">
              <div className="notes-section-head">
                <button
                  type="button"
                  className="notes-section-toggle"
                  onClick={() => setNotebooksOpen((v) => !v)}
                >
                  {notebooksOpen ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                  <span>Notebooks</span>
                </button>
                <button
                  type="button"
                  className="notes-icon-btn small"
                  title="New notebook"
                  aria-label="New notebook"
                  onClick={() => {
                    setNotebooksOpen(true);
                    setCreatingNb((v) => !v);
                  }}
                >
                  <FolderPlus size={14} />
                </button>
              </div>

              {creatingNb && (
                <form
                  className="notes-inline-form"
                  onSubmit={(e) => void handleCreateNotebook(e)}
                >
                  <input
                    type="text"
                    placeholder="Notebook name…"
                    value={newNbName}
                    autoFocus
                    onChange={(e) => setNewNbName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setCreatingNb(false);
                    }}
                  />
                </form>
              )}

              {notebooksOpen && (
                <div className="notes-nav-group">
                  {(sidebar?.notebooks ?? []).map((nb) => {
                    const isSelected =
                      view.kind === "notebook" && view.notebookId === nb.id;
                    return (
                      <div
                        key={nb.id}
                        className={`notes-nav-row ${isSelected ? "active" : ""}`}
                      >
                        <button
                          type="button"
                          className="notes-nav-item"
                          onClick={() => {
                            setView({ kind: "notebook", notebookId: nb.id });
                            setMobilePane("list");
                          }}
                        >
                          <Book size={14} />
                          <span className="notes-nav-label" title={nb.name}>
                            {nb.name}
                          </span>
                          <span className="notes-nav-count">
                            {nb.note_count}
                          </span>
                        </button>
                        <div className="notes-row-actions">
                          <button
                            type="button"
                            title="Rename notebook"
                            aria-label={`Rename ${nb.name}`}
                            onClick={() =>
                              void handleRenameNotebook(nb.id, nb.name)
                            }
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            title="Delete notebook"
                            aria-label={`Delete ${nb.name}`}
                            onClick={() =>
                              void handleDeleteNotebook(
                                nb.id,
                                nb.name,
                                nb.note_count,
                              )
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Tags */}
            <div className="notes-section-block">
              <div className="notes-section-head">
                <button
                  type="button"
                  className="notes-section-toggle"
                  onClick={() => setTagsOpen((v) => !v)}
                >
                  {tagsOpen ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                  <span>
                    Tags ({sidebar?.tags.length ?? 0})
                  </span>
                </button>
              </div>
              {tagsOpen && (
                <>
                  {(sidebar?.tags.length ?? 0) > 10 && (
                    <div className="notes-tag-filter">
                      <input
                        type="text"
                        placeholder="Filter tags…"
                        value={tagFilter}
                        onChange={(e) => setTagFilter(e.target.value)}
                      />
                    </div>
                  )}
                  <div className="notes-nav-group">
                    {filteredTags.map((t) => {
                      const isSelected =
                        view.kind === "tag" && view.tag === t.name;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`notes-nav-item ${isSelected ? "active" : ""}`}
                          onClick={() => {
                            setView({ kind: "tag", tag: t.name });
                            setMobilePane("list");
                          }}
                        >
                          <Tag size={13} />
                          <span className="notes-nav-label" title={t.name}>
                            {t.name}
                          </span>
                          <span className="notes-nav-count">
                            {t.note_count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>
        </aside>

        {/* Pane 2: Note list */}
        <section className="notes-list-pane" aria-label="Note list">
          <div className="notes-list-head">
            <div className="notes-search-box">
              <Search size={14} className="notes-search-icon" />
              <input
                type="search"
                placeholder="Search notes…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {searchInput && (
                <button
                  type="button"
                  className="notes-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchInput("")}
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <div className="notes-list-meta">
              <div className="notes-list-title" title={viewTitle}>
                <strong>{viewTitle}</strong>
                <span>{total}</span>
              </div>
              <div className="notes-list-controls">
                {view.kind === "trash" && total > 0 && (
                  <button
                    type="button"
                    className="notes-link-btn danger"
                    onClick={() => void handleEmptyTrash()}
                  >
                    Empty Trash
                  </button>
                )}
                <select
                  aria-label="Sort notes"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as NotesSort)}
                >
                  <option value="updated_desc">Updated</option>
                  <option value="created_desc">Created</option>
                  <option value="title_asc">Title</option>
                </select>
              </div>
            </div>
          </div>

          {listError && (
            <div className="notes-alert notes-alert-error">{listError}</div>
          )}

          <div className="notes-list-scroll">
            {loadingList && notes.length === 0 ? (
              <div className="notes-empty">Loading notes…</div>
            ) : notes.length === 0 ? (
              <div className="notes-empty">
                <p>No notes here yet.</p>
                {view.kind !== "trash" && (
                  <button
                    type="button"
                    className="notes-btn notes-btn-primary"
                    onClick={() => void handleNewNote()}
                  >
                    <Plus size={14} /> Create note
                  </button>
                )}
              </div>
            ) : (
              <>
                {notes.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`notes-card ${selectedId === item.id ? "active" : ""}`}
                    onClick={() => selectNote(item.id)}
                  >
                    <div className="notes-card-body">
                      <div className="notes-card-top">
                        <span className="notes-card-title">
                          {item.is_pinned && (
                            <Pin size={12} className="notes-card-pin" />
                          )}
                          {item.title}
                        </span>
                        <time className="notes-card-date">
                          {formatShortDate(item.updated_at)}
                        </time>
                      </div>
                      {item.snippet && (
                        <p className="notes-card-snippet">
                          {renderHighlightedSnippet(item.snippet)}
                        </p>
                      )}
                      <div className="notes-card-footer">
                        <span className="notes-card-nb">
                          {item.notebook_name}
                        </span>
                        {item.tags.slice(0, 3).map((t) => (
                          <span key={t} className="notes-card-tag">
                            #{t}
                          </span>
                        ))}
                        {item.tags.length > 3 && (
                          <span className="notes-card-tag">
                            +{item.tags.length - 3}
                          </span>
                        )}
                        {item.pdf_count > 0 && (
                          <span className="notes-card-badge">
                            <FileText size={11} /> {item.pdf_count}
                          </span>
                        )}
                        {item.attachment_count > item.pdf_count && (
                          <span className="notes-card-badge">
                            <Paperclip size={11} />{" "}
                            {item.attachment_count - item.pdf_count}
                          </span>
                        )}
                      </div>
                    </div>
                    {item.thumbnail_url && (
                      <img
                        src={item.thumbnail_url}
                        alt=""
                        className="notes-card-thumb"
                        loading="lazy"
                      />
                    )}
                  </button>
                ))}
                {notes.length < total && (
                  <button
                    type="button"
                    className="notes-load-more"
                    disabled={loadingList}
                    onClick={() => void loadList(notes.length)}
                  >
                    {loadingList
                      ? "Loading…"
                      : `Load more (${total - notes.length} remaining)`}
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        {/* Pane 3: Rich text + Markdown editor */}
        <div className="notes-editor-container">
          {loadingNote && !selectedNote ? (
            <div className="notes-empty">Opening note…</div>
          ) : noteError ? (
            <div className="notes-empty">{noteError}</div>
          ) : selectedNote ? (
            <NoteEditor
              note={selectedNote}
              notebooks={sidebar?.notebooks ?? []}
              allTags={sidebar?.tags ?? []}
              onUpdated={handleNoteUpdated}
              onDeleted={handleNoteDeleted}
              onReload={(id) => void loadSelectedNote(id)}
              onBackMobile={() => setMobilePane("list")}
            />
          ) : (
            <div className="notes-empty">
              <NotebookPen size={32} strokeWidth={1.4} />
              <p>Select a note or create a new one.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
