import type {
  AttachmentMeta,
  ImportSummary,
  NoteDetail,
  NoteListResponse,
  NotesSort,
  SidebarData,
} from "./types";

export class NotesApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = text || res.statusText || `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === "string") message = parsed.error;
    } catch {
      /* keep raw text */
    }
    throw new NotesApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export function fetchSidebar(): Promise<SidebarData> {
  return request<SidebarData>("/notes/api/sidebar");
}

export function fetchNotes(params: {
  notebook_id?: number;
  tag?: string;
  q?: string;
  pinned?: boolean;
  trashed?: boolean;
  sort?: NotesSort;
  limit?: number;
  offset?: number;
}): Promise<NoteListResponse> {
  const qs = new URLSearchParams();
  if (params.notebook_id !== undefined)
    qs.set("notebook_id", String(params.notebook_id));
  if (params.tag) qs.set("tag", params.tag);
  if (params.q) qs.set("q", params.q);
  if (params.pinned) qs.set("pinned", "true");
  if (params.trashed) qs.set("trashed", "true");
  if (params.sort) qs.set("sort", params.sort);
  if (params.limit !== undefined) qs.set("limit", String(params.limit));
  if (params.offset !== undefined) qs.set("offset", String(params.offset));
  const query = qs.toString();
  return request<NoteListResponse>(`/notes/api${query ? `?${query}` : ""}`);
}

export function fetchNote(id: number): Promise<NoteDetail> {
  return request<NoteDetail>(`/notes/api/${id}`);
}

export function createNote(payload: {
  title?: string;
  notebook_id?: number;
  notebook?: string;
  content_html?: string;
  content_md?: string;
  tags?: string[];
  is_pinned?: boolean;
}): Promise<NoteDetail> {
  return request<NoteDetail>("/notes/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function updateNote(
  id: number,
  payload: {
    version?: number;
    title?: string;
    notebook_id?: number;
    content_html?: string;
    content_md?: string;
    tags?: string[];
    is_pinned?: boolean;
    is_trashed?: boolean;
  },
): Promise<NoteDetail> {
  return request<NoteDetail>(`/notes/api/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function deleteNote(
  id: number,
  options?: { permanent?: boolean; version?: number },
): Promise<{ id: number; deleted: boolean; permanent: boolean }> {
  const qs = new URLSearchParams();
  if (options?.permanent) qs.set("permanent", "true");
  if (options?.version !== undefined) qs.set("version", String(options.version));
  const query = qs.toString();
  return request(`/notes/api/${id}${query ? `?${query}` : ""}`, {
    method: "DELETE",
  });
}

export function emptyTrash(): Promise<{ deleted: number }> {
  return request("/notes/api/trash/empty", { method: "POST" });
}

export function createNotebook(name: string): Promise<{ id: number; name: string }> {
  return request("/notes/api/notebooks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export function renameNotebook(
  id: number,
  name: string,
): Promise<{ id: number; name: string }> {
  return request(`/notes/api/notebooks/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export function deleteNotebook(
  id: number,
  moveTo?: number,
): Promise<{ id: number; deleted: boolean }> {
  const qs = moveTo !== undefined ? `?move_to=${moveTo}` : "";
  return request(`/notes/api/notebooks/${id}${qs}`, { method: "DELETE" });
}

export function uploadAttachment(
  noteId: number,
  file: File,
): Promise<AttachmentMeta> {
  const form = new FormData();
  form.append("file", file, file.name);
  return request<AttachmentMeta>(`/notes/api/${noteId}/attachments`, {
    method: "POST",
    body: form,
  });
}

export function deleteAttachment(
  attId: string,
): Promise<{ id: string; deleted: boolean }> {
  return request(`/notes/api/attachments/${encodeURIComponent(attId)}`, {
    method: "DELETE",
  });
}

export function importEnexFiles(
  files: File[],
  notebook?: string,
): Promise<ImportSummary> {
  const form = new FormData();
  if (notebook && notebook.trim()) {
    form.append("notebook", notebook.trim());
  }
  for (const file of files) {
    form.append("file", file, file.name);
  }
  return request<ImportSummary>("/notes/api/import/enex", {
    method: "POST",
    body: form,
  });
}
