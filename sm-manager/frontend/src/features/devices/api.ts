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
