import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Camera,
  ChevronRight,
  CookingPot,
  Cpu,
  ExternalLink,
  FileText,
  Gamepad2,
  HardDrive,
  Headphones,
  House,
  ImageMinus,
  ImagePlus,
  Monitor,
  Music,
  NotebookPen,
  Package,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Router,
  Search,
  Smartphone,
  Sofa,
  Trash2,
  WashingMachine,
  X,
  type LucideIcon,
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
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { Empty, Modal, Notice } from "../../components/Ui";
import { safeUrl } from "../../lib/api";
import { isWorkmode, withWorkmode } from "../../lib/workmode";
import {
  DOCUMENT_KINDS,
  KIND_LABELS,
  STATUSES,
  UNCATEGORIZED,
  clearThumbnail,
  createDevice,
  deleteDevice,
  formatPrice,
  getDevice,
  linkDocument,
  listDevices,
  personalNoteHtml,
  sections,
  setThumbnail,
  thumbnailBlob,
  thumbnailSrc,
  unlinkDocument,
  visibleCount,
  updateDevice,
  warrantyDays,
  type Device,
  type DeviceDetail,
  type DeviceFields,
  type DeviceList,
  type DocumentKind,
} from "./api";
import "./devices.css";

const PREVIEW = 5;
const CATEGORY_ICONS: [RegExp, LucideIcon][] = [
  [/comput|\bpc\b|laptop|server/i, Cpu],
  [/stor|nas|disk|drive/i, HardDrive],
  [/network|router|wi-?fi/i, Router],
  [/print/i, Printer],
  [/smart|home/i, House],
  [/display|screen|monitor|\btv\b/i, Monitor],
  [/audio|speaker|headphone|sound/i, Headphones],
  [/music|instrument|guitar|piano/i, Music],
  [/kitchen|cook/i, CookingPot],
  [/applianc|wash|clean/i, WashingMachine],
  [/furnitur|sofa|desk|chair/i, Sofa],
  [/phone|tablet|mobile/i, Smartphone],
  [/camera|photo/i, Camera],
  [/gam|console/i, Gamepad2],
];
function categoryIcon(category: string | null): LucideIcon {
  return CATEGORY_ICONS.find(([pattern]) => pattern.test(category ?? ""))?.[1] ?? Package;
}

function Thumb({ device, size = "sm" }: { device: Device; size?: "sm" | "lg" }) {
  const src = thumbnailSrc(device.thumbnail_url);
  const [failed, setFailed] = useState<string | null>(null);
  const Icon = categoryIcon(device.category);
  return (
    <span className="st-devices-thumb" data-size={size} aria-hidden="true">
      {src && failed !== src ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} />
      ) : (
        <Icon size={size === "lg" ? 34 : 18} />
      )}
    </span>
  );
}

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
  const [imageBusy, setImageBusy] = useState(false);
  const pickImage = async (file: File) => {
    setImageBusy(true);
    setError("");
    try {
      onChanged(await setThumbnail(device.id, device.version, await thumbnailBlob(file)));
    } catch (e) {
      setError(e instanceof Error ? `Image not saved: ${e.message}` : String(e));
    } finally {
      setImageBusy(false);
    }
  };
  const removeImage = async () => {
    setImageBusy(true);
    try {
      onChanged(await clearThumbnail(device.id, device.version));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImageBusy(false);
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
        <div className="st-devices-image">
          <Thumb device={device} size="lg" />
          <span className="st-devices-image-actions">
            <label className="st-devices-image-pick" title={device.thumbnail_url ? "Change image" : "Add image"}>
              <ImagePlus size={14} aria-hidden="true" />
              <span className="st-devices-visually-hidden">{device.thumbnail_url ? "Change image" : "Add image"}</span>
              <input
                type="file"
                accept="image/*"
                disabled={imageBusy}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void pickImage(file);
                }}
              />
            </label>
            {device.thumbnail_url && (
              <button
                className="st-devices-icon"
                onClick={() => void removeImage()}
                disabled={imageBusy}
                aria-label="Remove image"
                title="Remove image"
              >
                <ImageMinus size={14} aria-hidden="true" />
              </button>
            )}
          </span>
        </div>
        <div className="st-devices-title">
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

function Row({ device, selected, to }: { device: Device; selected: boolean; to: string }) {
  const subtitle = [productLine(device) !== device.name ? productLine(device) : "", device.location]
    .filter(Boolean)
    .join(" · ");
  return (
    <Link className="st-devices-row" to={to} aria-current={selected ? "page" : undefined}>
      <Thumb device={device} />
      <span className="st-devices-row-main">
        <strong>{device.name}</strong>
        {subtitle && <small>{subtitle}</small>}
      </span>
      <span className="st-devices-row-meta">
        {device.status !== "owned" && <StatusBadge status={device.status} />}
        <WarrantyBadge until={device.warranty_until} />
        {device.documents.length > 0 && (
          <span className="st-devices-doc-count" title={`${device.documents.length} documents`}>
            <FileText size={13} aria-hidden="true" /> {device.documents.length}
          </span>
        )}
      </span>
    </Link>
  );
}

function SectionBox({
  name,
  devices,
  href,
  deviceHref,
}: {
  name: string;
  devices: Device[];
  href: string;
  deviceHref: (id: number) => string;
}) {
  const Icon = categoryIcon(name === UNCATEGORIZED ? null : name);
  const more = devices.length - PREVIEW;
  return (
    <section className="st-devices-box" aria-label={name}>
      <Link className="st-devices-box-head" to={href}>
        <span className="st-devices-box-icon">
          <Icon size={20} aria-hidden="true" />
        </span>
        <span className="st-devices-box-title">
          <strong>{name}</strong>
          <small>
            {devices.length} {devices.length === 1 ? "device" : "devices"}
          </small>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </Link>
      <ul>
        {devices.slice(0, PREVIEW).map((d) => (
          <li key={d.id}>
            <Link className="st-devices-mini" to={deviceHref(d.id)}>
              <Thumb device={d} />
              <span className="st-devices-row-main">
                <strong>{d.name}</strong>
                {d.summary && <small>{d.summary}</small>}
              </span>
              {d.status !== "owned" && <StatusBadge status={d.status} />}
            </Link>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <Link className="st-devices-box-more" to={href}>
          Show all {devices.length}
        </Link>
      )}
    </section>
  );
}

export function Devices() {
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const workmode = isWorkmode(location.search);
  const selectedId = params.id ? Number(params.id) : null;
  // A section opened from the overview; null on the overview itself.
  const section = searchParams.get("category");
  const [list, setList] = useState<DeviceList | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [pages, setPages] = useState(1);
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
  useEffect(() => setPages(1), [section, query, status]);

  const address = (id: number | null, category: string | null = section) => {
    const search = category === null ? "" : `?${new URLSearchParams({ category })}`;
    return withWorkmode(`/devices${id === null ? "" : `/${id}`}${search}`, workmode);
  };
  const open = (id: number | null) => navigate(address(id));
  const changed = (saved: DeviceDetail) => {
    setDetail(saved);
    void refresh();
    if (saved.id !== selectedId) open(saved.id);
  };
  const overview = selectedId === null && section === null && !query.trim() && !status;

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (list?.devices ?? []).filter((d) => {
      if (section && (d.category?.trim() || UNCATEGORIZED) !== section) return false;
      if (status && d.status !== status) return false;
      const hay = [d.name, d.brand, d.model, d.category, d.summary, d.location, d.shop, d.serial_number]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [list, query, section, status]);
  const groups = useMemo(() => sections(filtered), [filtered]);
  const ordered = useMemo(() => groups.flatMap((g) => g.devices), [groups]);
  const shown = visibleCount(
    ordered.length,
    pages,
    ordered.findIndex((d) => d.id === selectedId),
  );
  let budget = shown;
  const visibleGroups = groups
    .map((g) => {
      const devices = g.devices.slice(0, Math.max(0, budget));
      budget -= devices.length;
      return { ...g, devices };
    })
    .filter((g) => g.devices.length);
  const categories = list?.categories ?? [];
  const allSections = useMemo(() => sections(list?.devices ?? []), [list]);
  const underWarranty = (list?.devices ?? []).filter((d) => (warrantyDays(d.warranty_until) ?? -1) >= 0).length;

  return (
    <div className="st-devices" data-mode={overview ? "overview" : "list"} data-detail={selectedId !== null}>
      <div className="st-devices-toolbar">
        {overview && <Link className="st-devices-back" to={withWorkmode("/device-dashboard", workmode)}><House size={16} /> Device dashboard</Link>}
        {!overview && (
          <Link
            className="st-devices-back"
            to={address(null, null)}
            onClick={() => {
              setQuery("");
              setStatus("");
            }}
          >
            <ArrowLeft size={16} aria-hidden="true" /> All sections
          </Link>
        )}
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
        {!overview && (
          <select
            aria-label="Category"
            value={section ?? ""}
            onChange={(e) => navigate(address(null, e.target.value || null))}
          >
            <option value="">All categories</option>
            {[...categories, ...(list?.devices.some((d) => !d.category?.trim()) ? [UNCATEGORIZED] : [])].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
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
          {overview || filtered.length === list.devices.length
            ? `${list.devices.length} devices`
            : `${filtered.length} of ${list.devices.length} devices`}
          {overview && allSections.length > 1 && ` in ${allSections.length} sections`}
          {underWarranty > 0 && ` · ${underWarranty} under warranty`}
          {!list.paperless_url && " · Paperless address not configured"}
        </p>
      )}
      {!list && !error && <Empty>Loading devices…</Empty>}
      {list && overview && (
        list.devices.length ? (
          <div className="st-devices-boxes">
            {allSections.map((g) => (
              <SectionBox
                key={g.name}
                name={g.name}
                devices={g.devices}
                href={address(null, g.name)}
                deviceHref={(id) => address(id, g.name)}
              />
            ))}
          </div>
        ) : (
          <Empty>No devices yet. Add one, or ask an agent with a product link.</Empty>
        )
      )}
      {list && !overview && (
        <div className="st-devices-panes">
          <div className="st-devices-list-pane">
            {!filtered.length && <Empty>No devices match.</Empty>}
            {visibleGroups.map((g) => (
              <section key={g.name} className="st-devices-group">
                <h2>{g.name}</h2>
                <ul>
                  {g.devices.map((d) => (
                    <li key={d.id}>
                      <Row device={d} selected={d.id === selectedId} to={address(d.id)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {shown < ordered.length && (
              <button className="st-devices-show-more" onClick={() => setPages((p) => p + 1)}>
                Show more ({ordered.length - shown} more)
              </button>
            )}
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
              !detailError &&
              selectedId === null && <Empty>Choose a device to see its details, documents and notes.</Empty>
            )}
          </div>
        </div>
      )}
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
