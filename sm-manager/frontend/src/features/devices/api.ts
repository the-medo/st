export const STATUSES = [
  "planned",
  "ordered",
  "owned",
  "rented",
  "returned",
  "sold",
  "retired",
] as const;
export type DeviceStatus = (typeof STATUSES)[number];

export const DOCUMENT_KINDS = [
  "manual",
  "quick_start",
  "invoice",
  "warranty",
  "datasheet",
  "other",
] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const KIND_LABELS: Record<DocumentKind, string> = {
  manual: "Manual",
  quick_start: "Quick start",
  invoice: "Invoice",
  warranty: "Warranty",
  datasheet: "Datasheet",
  other: "Document",
};

export type DeviceDocument = {
  paperless_id: number;
  kind: DocumentKind;
  title: string;
  language: string | null;
  source_url: string | null;
  added_at: number;
  url: string | null;
};

export type DeviceFields = {
  name: string;
  brand: string | null;
  model: string | null;
  category: string | null;
  status: DeviceStatus;
  summary: string | null;
  location: string | null;
  serial_number: string | null;
  shop: string | null;
  order_number: string | null;
  purchased_on: string | null;
  price: number | null;
  currency: string | null;
  warranty_until: string | null;
  product_url: string | null;
  support_url: string | null;
};

export type Device = DeviceFields & {
  id: number;
  note_id: number;
  /** Same-origin image served by Notes, or null. */
  thumbnail_url: string | null;
  created_at: number;
  updated_at: number;
  version: number;
  documents: DeviceDocument[];
};

export type DeviceNote = {
  id: number;
  title: string;
  content_html: string;
  content_text: string;
  version: number;
  updated_at: number;
  is_trashed: boolean;
  notebook: string;
  tags: string[];
};

export type DeviceDetail = Device & {
  note: DeviceNote | null;
  paperless_url: string | null;
};

export type DeviceList = {
  devices: Device[];
  categories: string[];
  paperless_url: string | null;
  notebook: string;
};

export class DevicesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: init?.body
      ? { "content-type": "application/json", ...init.headers }
      : init?.headers,
  });
  const text = await response.text();
  if (!response.ok) {
    let message = text || response.statusText || `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === "string") message = parsed.error;
    } catch {
      /* keep the raw text */
    }
    throw new DevicesApiError(response.status, message);
  }
  return JSON.parse(text) as T;
}

export const listDevices = () => request<DeviceList>("/devices/api");
export const getDevice = (id: number) =>
  request<DeviceDetail>(`/devices/api/${id}`);
export const createDevice = (fields: Partial<DeviceFields>) =>
  request<DeviceDetail>("/devices/api", {
    method: "POST",
    body: JSON.stringify(fields),
  });
export const updateDevice = (
  id: number,
  version: number,
  fields: Partial<DeviceFields>,
) =>
  request<DeviceDetail>(`/devices/api/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ ...fields, version }),
  });
export const deleteDevice = (id: number, version: number) =>
  request<{ deleted: number }>(`/devices/api/${id}?version=${version}`, {
    method: "DELETE",
  });
export const linkDocument = (
  id: number,
  version: number,
  document: {
    paperless_id: number;
    kind: DocumentKind;
    title: string;
    language?: string;
  },
) =>
  request<DeviceDetail>(`/devices/api/${id}/documents`, {
    method: "POST",
    body: JSON.stringify({ ...document, version }),
  });
export const unlinkDocument = (
  id: number,
  version: number,
  paperlessId: number,
) =>
  request<DeviceDetail>(
    `/devices/api/${id}/documents/${paperlessId}?version=${version}`,
    { method: "DELETE" },
  );

export const setThumbnail = (id: number, version: number, image: Blob) =>
  request<DeviceDetail>(`/devices/api/${id}/thumbnail?version=${version}`, {
    method: "PUT",
    body: image,
    headers: { "content-type": image.type || "application/octet-stream" },
  });
export const clearThumbnail = (id: number, version: number) =>
  request<DeviceDetail>(`/devices/api/${id}/thumbnail?version=${version}`, {
    method: "DELETE",
  });

/** Only images S.T. serves itself; anything else falls back to an icon. */
export function thumbnailSrc(url: string | null | undefined): string | null {
  return url && /^\/notes\/api\/attachments\/[\w-]+$/.test(url) ? url : null;
}

/** Shrink a picked image in the browser so a thumbnail stays a few kB. */
export async function thumbnailBlob(file: Blob, max = 512): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot resize images");
  const encode = (type: string, quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const webp = await encode("image/webp", 0.85);
  if (webp?.type === "image/webp") {
    bitmap.close();
    return webp;
  }
  // Browsers without WebP encoding: JPEG on white, since JPEG has no alpha.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const jpeg = await encode("image/jpeg", 0.88);
  if (!jpeg) throw new Error("Could not encode the image");
  return jpeg;
}

export const UNCATEGORIZED = "Uncategorized";
/** Devices still in the household come first in a section preview. */
const ACTIVE: ReadonlySet<string> = new Set(["owned", "rented", "ordered", "planned"]);

export type Section = { name: string; devices: Device[] };

/** Group by category (Uncategorized last), active devices first, then by name. */
export function sections(devices: Device[]): Section[] {
  const groups = new Map<string, Device[]>();
  for (const device of devices) {
    const name = device.category?.trim() || UNCATEGORIZED;
    groups.set(name, [...(groups.get(name) ?? []), device]);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });
  return [...groups.entries()]
    .sort(([a], [b]) =>
      a === UNCATEGORIZED ? 1 : b === UNCATEGORIZED ? -1 : byName(a, b),
    )
    .map(([name, list]) => ({
      name,
      devices: [...list].sort(
        (a, b) =>
          Number(ACTIVE.has(b.status)) - Number(ACTIVE.has(a.status)) ||
          byName(a.name, b.name),
      ),
    }));
}

export const PAGE_SIZE = 20;
/** How many list rows to show: the requested pages, always including the open device. */
export function visibleCount(total: number, pages: number, selectedIndex: number): number {
  return Math.min(total, Math.max(pages * PAGE_SIZE, selectedIndex + 1));
}

const CARD_HEADING = "<h2>Device details</h2>";

/** The personal part of a device note: everything after the managed block. */
export function personalNoteHtml(html: string): string {
  let current = html.trimStart();
  if (current.startsWith(CARD_HEADING)) {
    const end = current.indexOf("<hr>");
    current = end < 0 ? "" : current.slice(end + "<hr>".length).trim();
  }
  // The page shows its own Notes heading above this section.
  current = current.replace(/^<h2>\s*Notes\s*<\/h2>/i, "").trim();
  return current === "<p></p>" ? "" : current;
}

/** Days until the warranty ends (negative once it has ended), or null. */
export function warrantyDays(until: string | null, today = new Date()): number | null {
  if (!until || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return null;
  const [y, m, d] = until.split("-").map(Number) as [number, number, number];
  const end = Date.UTC(y, m - 1, d);
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((end - now) / 86_400_000);
}

export function formatPrice(price: number | null, currency: string | null) {
  if (price === null) return null;
  try {
    return new Intl.NumberFormat(undefined, {
      style: currency ? "currency" : "decimal",
      currency: currency ?? undefined,
      maximumFractionDigits: 2,
    }).format(price);
  } catch {
    return `${price} ${currency ?? ""}`.trim();
  }
}
