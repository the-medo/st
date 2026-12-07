import DOMPurify from "dompurify";
import {
  ExternalLink,
  FileText,
  NotebookPen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { Empty, Modal, Notice } from "../../components/Ui";
import { safeUrl } from "../../lib/api";
import { isWorkmode, withWorkmode } from "../../lib/workmode";
import {
  DOCUMENT_KINDS,
  KIND_LABELS,
  STATUSES,
  createDevice,
  deleteDevice,
  formatPrice,
  getDevice,
  linkDocument,
  listDevices,
  personalNoteHtml,
  unlinkDocument,
  updateDevice,
  warrantyDays,
  type Device,
  type DeviceDetail,
  type DeviceFields,
  type DeviceList,
  type DocumentKind,
} from "./api";
import "./devices.css";

const UNCATEGORIZED = "Uncategorized";

function productLine(device: Device) {
  const { brand, model } = device;
  if (brand && model?.toLowerCase().startsWith(brand.toLowerCase())) return model;
  return [brand, model].filter(Boolean).join(" ");
}

function WarrantyBadge({ until }: { until: string | null }) {
  const days = warrantyDays(until);
  if (days === null) return null;
  const state = days < 0 ? "ended" : days <= 60 ? "ending" : "active";
  const label =
    days < 0
      ? "Warranty ended"
      : days === 0
        ? "Warranty ends today"
        : days <= 60
          ? `Warranty: ${days} days left`
          : "Under warranty";
  return (
    <span className="st-devices-warranty" data-state={state} title={`Until ${until}`}>
      {label}
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <span className="st-devices-status" data-status={status}>
      {status}
    </span>
  );
}

function NoteBody({ html }: { html: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const clean = useMemo(
    () => DOMPurify.sanitize(personalNoteHtml(html), { USE_PROFILES: { html: true } }),
    [html],
  );
  useEffect(() => {
    ref.current?.querySelectorAll("a[href]").forEach((a) => {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    });
  }, [clean]);
  const empty = !clean.replace(/<[^>]*>/g, "").trim();
  return empty ? (
    <Empty>No personal notes yet. Add setup notes and fixes in Notes.</Empty>
  ) : (
    <div ref={ref} className="st-devices-note" dangerouslySetInnerHTML={{ __html: clean }} />
  );
}

type Draft = Record<keyof DeviceFields, string>;
const FIELD_KEYS: (keyof DeviceFields)[] = [
  "name",
  "brand",
  "model",
  "category",
  "status",
  "summary",
  "location",
  "serial_number",
  "shop",
  "order_number",
  "purchased_on",
  "price",
  "currency",
  "warranty_until",
  "product_url",
  "support_url",
];

function draftFrom(device?: Device): Draft {
  const draft = {} as Draft;
  for (const key of FIELD_KEYS) {
    const value = device?.[key];
    draft[key] = value === null || value === undefined ? "" : String(value);
  }
  if (!device) draft.status = "owned";
  return draft;
}

function changes(draft: Draft, device?: Device): Partial<DeviceFields> {
  const out: Record<string, unknown> = {};
  for (const key of FIELD_KEYS) {
    const raw = draft[key].trim();
    const value =
      key === "price" ? (raw ? Number(raw.replace(",", ".")) : null) : raw || null;
    const current = device?.[key] ?? null;
    if (!device ? value !== null : value !== current) out[key] = value;
  }
  return out as Partial<DeviceFields>;
}

function DeviceForm({
  device,
  categories,
  onSaved,
  close,
}: {
  device?: Device;
  categories: string[];
  onSaved: (saved: DeviceDetail) => void;
  close: () => void;
}) {
  const [draft, setDraft] = useState(() => draftFrom(device));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = (key: keyof DeviceFields, label: string, props: Record<string, unknown> = {}) => (
    <label className="st-devices-field">
      <span>{label}</span>
      <input
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
        {...props}
      />
    </label>
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const fields = changes(draft, device);
      if (device && !Object.keys(fields).length) return close();
      const saved = device
        ? await updateDevice(device.id, device.version, fields)
        : await createDevice(fields);
      onSaved(saved);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={device ? `Edit ${device.name}` : "Add device"} close={close}>
      <form className="st-devices-form" onSubmit={submit}>
        {error && <p className="st-devices-error" role="alert">{error}</p>}
        <div className="st-devices-form-grid">
          {field("name", "Name", { required: true, autoFocus: true })}
          {field("brand", "Brand")}
          {field("model", "Model")}
          {field("category", "Category", { list: "st-device-categories" })}
          <label className="st-devices-field">
            <span>Status</span>
            <select
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value })}
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          {field("location", "Location")}
          {field("shop", "Shop")}
          {field("order_number", "Order number")}
          {field("purchased_on", "Bought on", { type: "date" })}
          {field("warranty_until", "Warranty until", { type: "date" })}
          {field("price", "Price", { inputMode: "decimal" })}
          {field("currency", "Currency", { maxLength: 3, placeholder: "CZK" })}
          {field("serial_number", "Serial number")}
          {field("product_url", "Product page", { type: "url" })}
          {field("support_url", "Support page", { type: "url" })}
        </div>
        <label className="st-devices-field st-devices-wide">
          <span>Summary</span>
          <input
            value={draft.summary}
            onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
          />
        </label>
        <datalist id="st-device-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <footer className="st-devices-form-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="st-devices-primary" disabled={busy}>
            {busy ? "Saving…" : device ? "Save" : "Add device"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function LinkDocumentForm({
  device,
  onSaved,
}: {
  device: DeviceDetail;
  onSaved: (saved: DeviceDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [paperlessId, setPaperlessId] = useState("");
  const [kind, setKind] = useState<DocumentKind>("manual");
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState("en");
  const [error, setError] = useState("");
  if (!open)
    return (
      <button className="st-devices-small" onClick={() => setOpen(true)}>
        <Plus size={14} aria-hidden="true" /> Link Paperless document
      </button>
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      onSaved(
        await linkDocument(device.id, device.version, {
          paperless_id: Number(paperlessId),
          kind,
          title,
          language: language || undefined,
        }),
      );
      setOpen(false);
      setPaperlessId("");
      setTitle("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <form className="st-devices-link-form" onSubmit={submit}>
      {error && <p className="st-devices-error" role="alert">{error}</p>}
      <input
        aria-label="Paperless document ID"
        placeholder="Paperless ID"
        inputMode="numeric"
        pattern="[0-9]+"
        required
        value={paperlessId}
        onChange={(e) => setPaperlessId(e.target.value)}
      />
      <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as DocumentKind)}>
        {DOCUMENT_KINDS.map((k) => (
          <option key={k} value={k}>
            {KIND_LABELS[k]}
          </option>
        ))}
      </select>
      <input
        aria-label="Title"
        placeholder="Title"
        required
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <input
        aria-label="Language"
        placeholder="en"
        maxLength={16}
        value={language}
        onChange={(e) => setLanguage(e.target.value)}
      />
      <button type="submit" className="st-devices-primary">
        Link
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

function Detail({
  device,
  workmode,
  categories,
  onChanged,
  onDeleted,
  close,
}: {
  device: DeviceDetail;
  workmode: boolean;
  categories: string[];
  onChanged: (saved: DeviceDetail) => void;
  onDeleted: () => void;
  close: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const price = formatPrice(device.price, device.currency);
  const facts: [string, ReactNode][] = (
    [
      ["Brand and model", productLine(device) || null],
      ["Category", device.category],
      ["Location", device.location],
      ["Bought", [device.purchased_on, device.shop && `at ${device.shop}`].filter(Boolean).join(" ") || null],
      ["Order", device.order_number],
      ["Price", price],
      ["Warranty until", device.warranty_until],
      ["Serial number", device.serial_number],
    ] as [string, ReactNode][]
  ).filter(([, v]) => v !== null && v !== "");
  const remove = async () => {
    if (!confirm(`Remove ${device.name}? Its note moves to the trash.`)) return;
    try {
      await deleteDevice(device.id, device.version);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const unlink = async (paperlessId: number) => {
    try {
      onChanged(await unlinkDocument(device.id, device.version, paperlessId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <article className="st-devices-detail" aria-label={device.name}>
      <header className="st-devices-detail-head">
        <div>
          <h2>{device.name}</h2>
          {device.summary && <p className="st-devices-summary">{device.summary}</p>}
          <div className="st-devices-badges">
            <StatusBadge status={device.status} />
            <WarrantyBadge until={device.warranty_until} />
          </div>
        </div>
        <div className="st-devices-actions">
          <button onClick={() => setEditing(true)} aria-label="Edit device" title="Edit">
            <Pencil size={16} aria-hidden="true" />
          </button>
          <button onClick={remove} aria-label="Remove device" title="Remove">
            <Trash2 size={16} aria-hidden="true" />
          </button>
          <button className="st-devices-close" onClick={close} aria-label="Close details" title="Close">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      {error && <p className="st-devices-error" role="alert">{error}</p>}
      {facts.length > 0 && (
        <dl className="st-devices-facts">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(safeUrl(device.product_url ?? undefined) || safeUrl(device.support_url ?? undefined)) && (
        <p className="st-devices-links">
          {safeUrl(device.product_url ?? undefined) && (
            <a href={safeUrl(device.product_url ?? undefined)!} target="_blank" rel="noopener noreferrer">
              Product page <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
          {safeUrl(device.support_url ?? undefined) && (
            <a href={safeUrl(device.support_url ?? undefined)!} target="_blank" rel="noopener noreferrer">
              Support <ExternalLink size={13} aria-hidden="true" />
            </a>
          )}
        </p>
      )}
      <section className="st-devices-section">
        <h3>Documents</h3>
        {device.documents.length ? (
          <ul className="st-devices-docs">
            {device.documents.map((doc) => {
              const href = safeUrl(doc.url ?? undefined);
              return (
                <li key={doc.paperless_id}>
                  <FileText size={16} aria-hidden="true" />
                  <span className="st-devices-doc-kind">{KIND_LABELS[doc.kind] ?? doc.kind}</span>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      {doc.title}
                    </a>
                  ) : (
                    <span>{doc.title}</span>
                  )}
                  {doc.language && <span className="st-devices-lang">{doc.language}</span>}
                  <span className="st-devices-muted">#{doc.paperless_id}</span>
                  <button
                    className="st-devices-icon"
                    onClick={() => unlink(doc.paperless_id)}
                    aria-label={`Unlink ${doc.title}`}
                    title="Unlink"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty>No documents linked yet.</Empty>
        )}
        <LinkDocumentForm device={device} onSaved={onChanged} />
      </section>
      <section className="st-devices-section">
        <h3>
          Notes
          {device.note && !device.note.is_trashed && (
            <Link className="st-devices-note-link" to={withWorkmode(`/notes/${device.note.id}`, workmode)}>
              <NotebookPen size={14} aria-hidden="true" /> Open in Notes
            </Link>
          )}
        </h3>
        {device.note ? <NoteBody html={device.note.content_html} /> : <Empty>The note is missing.</Empty>}
      </section>
      {editing && (
        <DeviceForm
          device={device}
          categories={categories}
          close={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            onChanged(saved);
          }}
        />
      )}
    </article>
  );
}

export function Devices() {
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const workmode = isWorkmode(location.search);
  const selectedId = params.id ? Number(params.id) : null;
  const [list, setList] = useState<DeviceList | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [adding, setAdding] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setList(await listDevices());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (selectedId === null || !Number.isInteger(selectedId)) {
      setDetail(null);
      return;
    }
    let current = true;
    setDetailError("");
    getDevice(selectedId)
      .then((d) => current && setDetail(d))
      .catch((e) => current && setDetailError(e instanceof Error ? e.message : String(e)));
    return () => {
      current = false;
    };
  }, [selectedId]);

  const open = (id: number | null) =>
    navigate(withWorkmode(id === null ? "/devices" : `/devices/${id}`, workmode));
  const changed = (saved: DeviceDetail) => {
    setDetail(saved);
    void refresh();
    if (saved.id !== selectedId) open(saved.id);
  };

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (list?.devices ?? []).filter((d) => {
      if (category && (d.category ?? UNCATEGORIZED) !== category) return false;
      if (status && d.status !== status) return false;
      const hay = [d.name, d.brand, d.model, d.category, d.summary, d.location, d.shop, d.serial_number]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [list, query, category, status]);
  const groups = useMemo(() => {
    const map = new Map<string, Device[]>();
    for (const d of filtered) {
      const key = d.category ?? UNCATEGORIZED;
      map.set(key, [...(map.get(key) ?? []), d]);
    }
    return [...map.entries()];
  }, [filtered]);
  const categories = list?.categories ?? [];
  const underWarranty = (list?.devices ?? []).filter((d) => (warrantyDays(d.warranty_until) ?? -1) >= 0).length;

  return (
    <div className="st-devices" data-detail={selectedId !== null}>
      <div className="st-devices-list-pane">
        <div className="st-devices-toolbar">
          <label className="st-devices-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search devices"
              aria-label="Search devices"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {[...categories, ...(list?.devices.some((d) => !d.category) ? [UNCATEGORIZED] : [])].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <button onClick={() => void refresh()} aria-label="Refresh" title="Refresh">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button className="st-devices-primary" onClick={() => setAdding(true)}>
            <Plus size={16} aria-hidden="true" /> Add
          </button>
        </div>
        {error && <Notice retry={() => void refresh()}>{error}</Notice>}
        {list && (
          <p className="st-devices-count">
            {filtered.length === list.devices.length
              ? `${list.devices.length} devices`
              : `${filtered.length} of ${list.devices.length} devices`}
            {underWarranty > 0 && ` · ${underWarranty} under warranty`}
            {!list.paperless_url && " · Paperless address not configured"}
          </p>
        )}
        {!list && !error && <Empty>Loading devices…</Empty>}
        {list && !filtered.length && (
          <Empty>{list.devices.length ? "No devices match." : "No devices yet. Add one, or ask an agent with a product link."}</Empty>
        )}
        {groups.map(([group, devices]) => (
          <section key={group} className="st-devices-group">
            <h2>{group}</h2>
            <ul>
              {devices.map((d) => (
                <li key={d.id}>
                  <button
                    className="st-devices-row"
                    aria-current={d.id === selectedId ? "true" : undefined}
                    onClick={() => open(d.id)}
                  >
                    <span className="st-devices-row-main">
                      <strong>{d.name}</strong>
                      <small>{[productLine(d) !== d.name ? productLine(d) : "", d.location].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span className="st-devices-row-meta">
                      {d.status !== "owned" && <StatusBadge status={d.status} />}
                      <WarrantyBadge until={d.warranty_until} />
                      {d.documents.length > 0 && (
                        <span className="st-devices-doc-count" title={`${d.documents.length} documents`}>
                          <FileText size={13} aria-hidden="true" /> {d.documents.length}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className="st-devices-detail-pane">
        {detailError && <Notice>{detailError}</Notice>}
        {detail ? (
          <Detail
            key={detail.id}
            device={detail}
            workmode={workmode}
            categories={categories}
            onChanged={changed}
            onDeleted={() => {
              setDetail(null);
              void refresh();
              open(null);
            }}
            close={() => open(null)}
          />
        ) : (
          !detailError && selectedId === null && <Empty>Choose a device to see its details, documents and notes.</Empty>
        )}
      </div>
      {adding && (
        <DeviceForm
          categories={categories}
          close={() => setAdding(false)}
          onSaved={(saved) => {
            setAdding(false);
            changed(saved);
          }}
        />
      )}
    </div>
  );
}
