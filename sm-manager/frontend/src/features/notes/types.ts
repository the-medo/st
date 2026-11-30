export type Notebook = {
  id: number;
  name: string;
  stack: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
  note_count: number;
};

export type TagSummary = {
  id: number;
  name: string;
  note_count: number;
};

export type SidebarData = {
  notebooks: Notebook[];
  tags: TagSummary[];
  counts: {
    all: number;
    pinned: number;
    trashed: number;
  };
};

export type AttachmentMeta = {
  id: string;
  note_id: number;
  filename: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  rel_path: string;
  width: number | null;
  height: number | null;
  created_at: number;
  url: string;
};

export type NoteSummary = {
  id: number;
  notebook_id: number;
  notebook_name: string;
  title: string;
  snippet: string;
  tags: string[];
  is_pinned: boolean;
  is_trashed: boolean;
  created_at: number;
  updated_at: number;
  version: number;
  attachment_count: number;
  pdf_count: number;
  thumbnail_url: string | null;
};

export type NoteDetail = {
  id: number;
  guid: string | null;
  notebook_id: number;
  notebook_name: string;
  title: string;
  content_html: string;
  content_md: string;
  content_text: string;
  body: string;
  source_url: string | null;
  tags: string[];
  attachments: AttachmentMeta[];
  is_pinned: boolean;
  is_trashed: boolean;
  created_at: number;
  updated_at: number;
  version: number;
};

export type NoteListResponse = {
  notes: NoteSummary[];
  total: number;
  limit: number;
  offset: number;
};

export type ImportSummary = {
  files_processed: number;
  notebooks_touched: string[];
  notes_imported: number;
  notes_skipped: number;
  attachments_imported: number;
  bytes_written: number;
  errors: string[];
};

export type NotesSort = "updated_desc" | "created_desc" | "title_asc";

export type NotesView =
  | { kind: "all" }
  | { kind: "pinned" }
  | { kind: "trash" }
  | { kind: "notebook"; notebookId: number }
  | { kind: "tag"; tag: string };
