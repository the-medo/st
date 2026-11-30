import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import {
  Table,
  TableCell,
  TableHeader,
  TableRow,
} from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import {
  ArrowLeft,
  Bold,
  CheckSquare,
  Code,
  ExternalLink,
  FileCode2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Quote,
  RotateCcw,
  Strikethrough,
  Table as TableIcon,
  Tag as TagIcon,
  Trash2,
  Type,
  Underline as UnderlineIcon,
  Unlink,
  X,
} from "lucide-react";
import {
  deleteAttachment,
  deleteNote,
  NotesApiError,
  updateNote,
  uploadAttachment,
} from "./api";
import { htmlToMarkdown, markdownToHtml } from "./markdown";
import type { AttachmentMeta, Notebook, NoteDetail, TagSummary } from "./types";

type EditorMode = "rich" | "markdown";
type SaveState = "idle" | "saving" | "saved" | "conflict" | "error";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(unix: number): string {
  if (!unix) return "";
  return new Date(unix * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function NoteEditor({
  note,
  notebooks,
  allTags,
  onUpdated,
  onDeleted,
  onReload,
  onBackMobile,
}: {
  note: NoteDetail;
  notebooks: Notebook[];
  allTags: TagSummary[];
  onUpdated: (note: NoteDetail) => void;
  onDeleted: (id: number) => void;
  onReload: (id: number) => void;
  onBackMobile?: () => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [notebookId, setNotebookId] = useState(note.notebook_id);
  const [tags, setTags] = useState<string[]>(note.tags);
  const [tagInput, setTagInput] = useState("");
  const [attachments, setAttachments] = useState<AttachmentMeta[]>(
    note.attachments,
  );
  const [mode, setMode] = useState<EditorMode>("rich");
  const [markdown, setMarkdown] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [linkPopover, setLinkPopover] = useState<{
    href: string;
    top: number;
    left: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const versionRef = useRef(note.version);
  const noteIdRef = useRef(note.id);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{
    title?: string;
    notebook_id?: number;
    content_html?: string;
    content_md?: string;
    tags?: string[];
  }>({});
  const hydratingRef = useRef(false);

  const flushSave = useCallback(async () => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const patch = pendingRef.current;
    if (Object.keys(patch).length === 0) return;
    pendingRef.current = {};
    const targetId = noteIdRef.current;
    setSaveState("saving");
    setSaveError("");
    try {
      const updated = await updateNote(targetId, {
        version: versionRef.current,
        ...patch,
      });
      if (noteIdRef.current === targetId) {
        versionRef.current = updated.version;
        setSaveState("saved");
        onUpdated(updated);
      }
    } catch (err) {
      if (err instanceof NotesApiError && err.status === 409) {
        setSaveState("conflict");
        setSaveError("This note changed elsewhere. Reload to get the latest version.");
      } else {
        setSaveState("error");
        setSaveError(err instanceof Error ? err.message : "Could not save note");
      }
    }
  }, [onUpdated]);

  const scheduleSave = useCallback(
    (patch: {
      title?: string;
      notebook_id?: number;
      content_html?: string;
      content_md?: string;
      tags?: string[];
    }) => {
      pendingRef.current = { ...pendingRef.current, ...patch };
      setSaveState("saving");
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        void flushSave();
      }, 650);
    },
    [flushSave],
  );

  const handleUploadFiles = useCallback(
    async (files: File[], insertIntoEditor: boolean) => {
      if (!files.length || note.is_trashed) return;
      setUploading(true);
      setSaveError("");
      try {
        for (const file of files) {
          const att = await uploadAttachment(noteIdRef.current, file);
          versionRef.current += 1;
          setAttachments((prev) => [...prev, att]);
          if (insertIntoEditor && editor) {
            if (att.mime.startsWith("image/")) {
              editor
                .chain()
                .focus()
                .setImage({ src: att.url, alt: att.filename })
                .run();
            } else {
              editor
                .chain()
                .focus()
                .insertContent(
                  `<p class="st-attachment-embed"><a href="${att.url}" target="_blank" rel="noopener noreferrer">${att.filename}</a></p>`,
                )
                .run();
            }
          }
        }
      } catch (err) {
        setSaveState("error");
        setSaveError(
          err instanceof Error ? err.message : "Attachment upload failed",
        );
      } finally {
        setUploading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [note.is_trashed],
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: {
          openOnClick: false,
          autolink: true,
        },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Image.configure({ inline: false, allowBase64: false }),
      Placeholder.configure({
        placeholder:
          "Start writing… Markdown shortcuts (# Heading, - [ ] Task, **bold**, ```code```) work right here.",
      }),
    ],
    content: note.content_html || "",
    editable: !note.is_trashed,
    onUpdate: ({ editor: ed }) => {
      if (hydratingRef.current) return;
      const html = ed.getHTML();
      scheduleSave({ content_html: html });
    },
    editorProps: {
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest("a");
        const href = anchor?.getAttribute("href")?.trim();
        if (anchor && href) {
          if (event.metaKey || event.ctrlKey || event.button === 1) {
            event.preventDefault();
            window.open(href, "_blank", "noopener,noreferrer");
            setLinkPopover(null);
            return true;
          }
          const rect = anchor.getBoundingClientRect();
          const left = Math.min(
            Math.max(12, rect.left),
            Math.max(12, window.innerWidth - 360),
          );
          const below = rect.bottom + 8;
          const top =
            below + 48 > window.innerHeight ? Math.max(12, rect.top - 48) : below;
          setLinkPopover({ href, top, left });
          return false;
        }
        setLinkPopover(null);
        return false;
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.files;
        if (items && items.length > 0) {
          event.preventDefault();
          void handleUploadFiles(Array.from(items), true);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const items = event.dataTransfer?.files;
        if (items && items.length > 0) {
          event.preventDefault();
          void handleUploadFiles(Array.from(items), true);
          return true;
        }
        return false;
      },
    },
  });

  // Sync state when switching to a different note or after reload
  useEffect(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingRef.current = {};
    noteIdRef.current = note.id;
    versionRef.current = note.version;
    setTitle(note.title);
    setNotebookId(note.notebook_id);
    setTags(note.tags);
    setAttachments(note.attachments);
    setSaveState("idle");
    setSaveError("");
    setMode("rich");
    setLinkPopover(null);
    if (editor) {
      hydratingRef.current = true;
      editor.setEditable(!note.is_trashed);
      editor.commands.setContent(note.content_html || "", { emitUpdate: false });
      hydratingRef.current = false;
    }
  }, [note.id, note.is_trashed, editor]);

  // Also refresh content when user explicitly reloads after a conflict
  useEffect(() => {
    if (saveState === "conflict" && versionRef.current !== note.version) {
      versionRef.current = note.version;
      setTitle(note.title);
      setNotebookId(note.notebook_id);
      setTags(note.tags);
      setAttachments(note.attachments);
      setSaveState("idle");
      setSaveError("");
      if (editor) {
        hydratingRef.current = true;
        editor.commands.setContent(note.content_html || "", { emitUpdate: false });
        hydratingRef.current = false;
      }
    }
  }, [note, saveState, editor]);

  // Flush pending edits on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        void flushSave();
      }
    };
  }, [flushSave]);

  // Dismiss link popover on Escape or outside click
  useEffect(() => {
    if (!linkPopover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLinkPopover(null);
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        popoverRef.current?.contains(target) ||
        target?.closest(".notes-tiptap-wrap a")
      ) {
        return;
      }
      setLinkPopover(null);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [linkPopover]);

  // Ctrl/Cmd+S immediate save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void flushSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flushSave]);

  const switchMode = (next: EditorMode) => {
    if (next === mode || !editor) return;
    if (next === "markdown") {
      setMarkdown(htmlToMarkdown(editor.getHTML()));
      setMode("markdown");
    } else {
      const html = markdownToHtml(markdown);
      hydratingRef.current = true;
      editor.commands.setContent(html, { emitUpdate: false });
      hydratingRef.current = false;
      scheduleSave({ content_html: html, content_md: markdown });
      setMode("rich");
    }
  };

  const handleMarkdownChange = (value: string) => {
    setMarkdown(value);
    const html = markdownToHtml(value);
    scheduleSave({ content_html: html, content_md: value });
  };

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (value.trim()) {
      scheduleSave({ title: value });
    }
  };

  const handleNotebookChange = async (nextId: number) => {
    setNotebookId(nextId);
    pendingRef.current = { ...pendingRef.current, notebook_id: nextId };
    await flushSave();
  };

  const addTag = async (raw: string) => {
    const clean = raw.trim();
    if (!clean) return;
    if (tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTagInput("");
      return;
    }
    const next = [...tags, clean];
    setTags(next);
    setTagInput("");
    pendingRef.current = { ...pendingRef.current, tags: next };
    await flushSave();
  };

  const removeTag = async (name: string) => {
    const next = tags.filter((t) => t !== name);
    setTags(next);
    pendingRef.current = { ...pendingRef.current, tags: next };
    await flushSave();
  };

  const togglePin = async () => {
    await flushSave();
    try {
      const updated = await updateNote(note.id, {
        version: versionRef.current,
        is_pinned: !note.is_pinned,
      });
      versionRef.current = updated.version;
      onUpdated(updated);
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : "Failed to update pin");
    }
  };

  const toggleTrash = async (restore: boolean) => {
    await flushSave();
    try {
      if (restore) {
        const updated = await updateNote(note.id, {
          version: versionRef.current,
          is_trashed: false,
        });
        versionRef.current = updated.version;
        onUpdated(updated);
      } else {
        await deleteNote(note.id, { version: versionRef.current, permanent: false });
        onDeleted(note.id);
      }
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : "Action failed");
    }
  };

  const deleteForever = async () => {
    if (!confirm(`Permanently delete "${note.title}" and its attachments?`))
      return;
    try {
      await deleteNote(note.id, { version: versionRef.current, permanent: true });
      onDeleted(note.id);
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const removeAttachment = async (attId: string) => {
    try {
      await deleteAttachment(attId);
      versionRef.current += 1;
      setAttachments((prev) => prev.filter((a) => a.id !== attId));
    } catch (err) {
      setSaveState("error");
      setSaveError(
        err instanceof Error ? err.message : "Could not delete attachment",
      );
    }
  };

  const setLink = () => {
    if (!editor) return;
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = prompt("Link URL (leave empty to remove):", prev || "https://");
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor
      .chain()
      .focus()
      .extendMarkRange("link")
      .setLink({ href: url.trim() })
      .run();
  };

  return (
    <div className="notes-editor-pane">
      {/* Top meta bar */}
      <div className="notes-editor-topbar">
        <div className="notes-editor-topbar-left">
          {onBackMobile && (
            <button
              type="button"
              className="notes-icon-btn notes-mobile-back"
              aria-label="Back to list"
              onClick={onBackMobile}
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <select
            className="notes-notebook-select"
            aria-label="Notebook"
            value={notebookId}
            disabled={note.is_trashed}
            onChange={(e) => void handleNotebookChange(Number(e.target.value))}
          >
            {notebooks.map((nb) => (
              <option key={nb.id} value={nb.id}>
                {nb.name}
              </option>
            ))}
          </select>
          <span className="notes-meta-date">
            Updated {formatDate(note.updated_at)}
          </span>
        </div>

        <div className="notes-editor-topbar-right">
          <span className={`notes-save-pill state-${saveState}`}>
            {uploading
              ? "Uploading…"
              : saveState === "saving"
                ? "Saving…"
                : saveState === "saved"
                  ? "Saved"
                  : saveState === "conflict"
                    ? "Conflict"
                    : saveState === "error"
                      ? "Error"
                      : ""}
          </span>

          {!note.is_trashed ? (
            <>
              <button
                type="button"
                className={`notes-icon-btn ${note.is_pinned ? "active" : ""}`}
                title={note.is_pinned ? "Unpin note" : "Pin note"}
                aria-label={note.is_pinned ? "Unpin note" : "Pin note"}
                onClick={() => void togglePin()}
              >
                {note.is_pinned ? <PinOff size={15} /> : <Pin size={15} />}
              </button>
              <button
                type="button"
                className="notes-icon-btn danger"
                title="Move to trash"
                aria-label="Move to trash"
                onClick={() => void toggleTrash(false)}
              >
                <Trash2 size={15} />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="notes-btn"
                onClick={() => void toggleTrash(true)}
              >
                <RotateCcw size={14} />
                <span>Restore</span>
              </button>
              <button
                type="button"
                className="notes-btn notes-btn-danger"
                onClick={() => void deleteForever()}
              >
                <Trash2 size={14} />
                <span>Delete forever</span>
              </button>
            </>
          )}
        </div>
      </div>

      {saveError && (
        <div className="notes-editor-banner">
          <span>{saveError}</span>
          {saveState === "conflict" && (
            <button
              type="button"
              className="notes-btn"
              onClick={() => onReload(note.id)}
            >
              Reload latest
            </button>
          )}
        </div>
      )}

      {/* Title + tags */}
      <div className="notes-editor-header">
        <input
          className="notes-title-input"
          type="text"
          value={title}
          placeholder="Untitled note"
          disabled={note.is_trashed}
          onChange={(e) => handleTitleChange(e.target.value)}
        />
        <div className="notes-tags-bar">
          <TagIcon size={13} className="notes-tags-icon" />
          {tags.map((t) => (
            <span key={t} className="notes-tag-pill">
              {t}
              {!note.is_trashed && (
                <button
                  type="button"
                  aria-label={`Remove tag ${t}`}
                  onClick={() => void removeTag(t)}
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
          {!note.is_trashed && (
            <form
              className="notes-tag-form"
              onSubmit={(e) => {
                e.preventDefault();
                void addTag(tagInput);
              }}
            >
              <input
                type="text"
                list="st-notes-tag-suggestions"
                placeholder="+ Add tag"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "," || e.key === "Enter") {
                    if (tagInput.trim()) {
                      e.preventDefault();
                      void addTag(tagInput);
                    }
                  }
                }}
              />
              <datalist id="st-notes-tag-suggestions">
                {allTags.map((t) => (
                  <option key={t.id} value={t.name} />
                ))}
              </datalist>
            </form>
          )}
        </div>
        {note.source_url && (
          <a
            className="notes-source-url"
            href={note.source_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ExternalLink size={12} />
            <span>{note.source_url}</span>
          </a>
        )}
      </div>

      {/* Formatting toolbar + Rich Text / Markdown toggle */}
      {!note.is_trashed && (
        <div className="notes-toolbar" role="toolbar" aria-label="Formatting">
          <div className="notes-toolbar-group">
            {mode === "rich" && editor && (
              <>
                <button
                  type="button"
                  className={editor.isActive("bold") ? "active" : ""}
                  title="Bold (Ctrl+B)"
                  onClick={() => editor.chain().focus().toggleBold().run()}
                >
                  <Bold size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("italic") ? "active" : ""}
                  title="Italic (Ctrl+I)"
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                >
                  <Italic size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("underline") ? "active" : ""}
                  title="Underline (Ctrl+U)"
                  onClick={() => editor.chain().focus().toggleUnderline().run()}
                >
                  <UnderlineIcon size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("strike") ? "active" : ""}
                  title="Strikethrough"
                  onClick={() => editor.chain().focus().toggleStrike().run()}
                >
                  <Strikethrough size={15} />
                </button>
                <span className="notes-toolbar-sep" />
                <button
                  type="button"
                  className={
                    editor.isActive("heading", { level: 1 }) ? "active" : ""
                  }
                  title="Heading 1"
                  onClick={() =>
                    editor.chain().focus().toggleHeading({ level: 1 }).run()
                  }
                >
                  <Heading1 size={15} />
                </button>
                <button
                  type="button"
                  className={
                    editor.isActive("heading", { level: 2 }) ? "active" : ""
                  }
                  title="Heading 2"
                  onClick={() =>
                    editor.chain().focus().toggleHeading({ level: 2 }).run()
                  }
                >
                  <Heading2 size={15} />
                </button>
                <button
                  type="button"
                  className={
                    editor.isActive("heading", { level: 3 }) ? "active" : ""
                  }
                  title="Heading 3"
                  onClick={() =>
                    editor.chain().focus().toggleHeading({ level: 3 }).run()
                  }
                >
                  <Heading3 size={15} />
                </button>
                <span className="notes-toolbar-sep" />
                <button
                  type="button"
                  className={editor.isActive("bulletList") ? "active" : ""}
                  title="Bullet list"
                  onClick={() =>
                    editor.chain().focus().toggleBulletList().run()
                  }
                >
                  <List size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("orderedList") ? "active" : ""}
                  title="Numbered list"
                  onClick={() =>
                    editor.chain().focus().toggleOrderedList().run()
                  }
                >
                  <ListOrdered size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("taskList") ? "active" : ""}
                  title="Checklist"
                  onClick={() => editor.chain().focus().toggleTaskList().run()}
                >
                  <CheckSquare size={15} />
                </button>
                <span className="notes-toolbar-sep" />
                <button
                  type="button"
                  className={editor.isActive("blockquote") ? "active" : ""}
                  title="Quote"
                  onClick={() =>
                    editor.chain().focus().toggleBlockquote().run()
                  }
                >
                  <Quote size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("codeBlock") ? "active" : ""}
                  title="Code block"
                  onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                >
                  <Code size={15} />
                </button>
                <button
                  type="button"
                  title="Insert 3x3 table"
                  onClick={() =>
                    editor
                      .chain()
                      .focus()
                      .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                      .run()
                  }
                >
                  <TableIcon size={15} />
                </button>
                <button
                  type="button"
                  className={editor.isActive("link") ? "active" : ""}
                  title="Add link"
                  onClick={setLink}
                >
                  <Link2 size={15} />
                </button>
                <span className="notes-toolbar-sep" />
                <button
                  type="button"
                  title="Attach image or file (saved to NAS)"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip size={15} />
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    void handleUploadFiles(list, true);
                  }}
                />
              </>
            )}
            {mode === "markdown" && (
              <span className="notes-md-hint">
                Markdown source mode — switches cleanly back to Rich Text
              </span>
            )}
          </div>

          <div className="notes-mode-switch" role="group" aria-label="Editor mode">
            <button
              type="button"
              className={mode === "rich" ? "active" : ""}
              onClick={() => switchMode("rich")}
            >
              <Type size={13} />
              <span>Rich</span>
            </button>
            <button
              type="button"
              className={mode === "markdown" ? "active" : ""}
              onClick={() => switchMode("markdown")}
            >
              <FileCode2 size={13} />
              <span>Markdown</span>
            </button>
          </div>
        </div>
      )}

      {/* Body area */}
      <div
        className="notes-editor-scroll"
        onScroll={() => {
          if (linkPopover) setLinkPopover(null);
        }}
      >
        {mode === "rich" ? (
          <EditorContent editor={editor} className="notes-tiptap-wrap" />
        ) : (
          <textarea
            className="notes-markdown-editor"
            value={markdown}
            placeholder="Write Markdown…"
            onChange={(e) => handleMarkdownChange(e.target.value)}
          />
        )}

        {linkPopover && mode === "rich" && (
          <div
            ref={popoverRef}
            className="notes-link-popover"
            style={{ top: linkPopover.top, left: linkPopover.left }}
            role="dialog"
            aria-label="Link actions"
          >
            <a
              className="notes-link-popover-open"
              href={linkPopover.href}
              target="_blank"
              rel="noopener noreferrer"
              title={linkPopover.href}
              onClick={() => setLinkPopover(null)}
            >
              <ExternalLink size={13} />
              <span>{linkPopover.href}</span>
            </a>
            {!note.is_trashed && editor && (
              <>
                <button
                  type="button"
                  className="notes-link-popover-btn"
                  title="Edit link"
                  aria-label="Edit link"
                  onClick={() => {
                    setLinkPopover(null);
                    setLink();
                  }}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="notes-link-popover-btn danger"
                  title="Remove link"
                  aria-label="Remove link"
                  onClick={() => {
                    editor.chain().focus().extendMarkRange("link").unsetLink().run();
                    setLinkPopover(null);
                  }}
                >
                  <Unlink size={13} />
                </button>
              </>
            )}
          </div>
        )}

        {/* Attachments strip (NAS blobs: PDFs, files, images) */}
        {attachments.length > 0 && (
          <section className="notes-attachments" aria-label="Attachments">
            <div className="notes-attachments-head">
              <span>
                <Paperclip size={13} /> Attachments ({attachments.length})
              </span>
              {!note.is_trashed && (
                <button
                  type="button"
                  className="notes-link-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Plus size={12} /> Add file
                </button>
              )}
            </div>
            <div className="notes-attachments-grid">
              {attachments.map((att) => {
                const isImage = att.mime.startsWith("image/");
                const isPdf = att.mime === "application/pdf";
                return (
                  <div key={att.id} className="notes-att-card">
                    <a
                      href={att.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="notes-att-link"
                      title={att.filename}
                    >
                      {isImage ? (
                        <img
                          src={att.url}
                          alt={att.filename}
                          className="notes-att-thumb"
                          loading="lazy"
                        />
                      ) : (
                        <div className="notes-att-icon">
                          <FileText size={20} />
                          {isPdf && <small>PDF</small>}
                        </div>
                      )}
                      <div className="notes-att-info">
                        <strong>{att.filename}</strong>
                        <small>{formatBytes(att.size_bytes)}</small>
                      </div>
                    </a>
                    {!note.is_trashed && (
                      <button
                        type="button"
                        className="notes-att-delete"
                        aria-label={`Remove ${att.filename}`}
                        onClick={() => void removeAttachment(att.id)}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
