export type Kind = "subscription" | "flight" | "tokens" | "custom" | "other";
type Tons = Partial<Record<Kind, number>>;

export type WrenHistory =
  | { connected: false }
  | {
      connected: true;
      updated: number;
      stale?: boolean;
      since: string | null;
      tons: number;
      inProgressTons: number;
      equivalents: { treesPerYear: number; kmDriven: number; flights: number };
      paidUsdCents: number;
      years: { year: string; tons: Tons }[];
      months: { month: string; tons: Tons }[];
      purchases: { day: string; tons: number; usdCents: number | null; kinds: Kind[]; certificate: string | null }[];
      projects: { name: string; tons: number; url: string | null }[];
      earlierProjectsTons: number;
    };

// Fixed order, so a colour always means the same reason. Validated against the page's dark green cards.
export const KINDS: { id: Kind; label: string; color: string }[] = [
  { id: "subscription", label: "Subscription", color: "#3fae64" },
  { id: "flight", label: "Flights", color: "#338ced" },
  { id: "tokens", label: "Tokens", color: "#e76624" },
  { id: "custom", label: "Custom period", color: "#9887ef" },
  { id: "other", label: "Other", color: "#8d968f" },
];
const byId = new Map(KINDS.map((kind) => [kind.id, kind]));
export const kind = (id: Kind) => byId.get(id) ?? byId.get("other")!;

const twoDigits = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function tonnes(value: number) {
  return value > 0 && value < 0.005 ? "<0.01" : twoDigits.format(value);
}

export const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const approx = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

export function monthYear(day: string) {
  return new Date(day + "T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** When the saved reading was taken, in the viewer's time zone: "today at 06:12", "yesterday at 06:12" or "on 5 Dec at 06:12". */
export function readingTime(updated: number, now = new Date()) {
  const at = new Date(updated * 1000);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  return `on ${at.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${time}`;
}

export function purchaseLabel(kinds: Kind[]) {
  return kinds.map((id) => kind(id).label).join(" + ");
}

export type Bar = ReturnType<typeof stack>[number];

/** Stacked bars: segments in the fixed kind order, heights as a share of the tallest bar. */
function stack(entries: { key: string; label: string; name: string; tons: Tons }[]) {
  const totals = entries.map((entry) => Object.values(entry.tons).reduce((sum, value) => sum + (value ?? 0), 0));
  const tallest = Math.max(0, ...totals);
  return entries.map((entry, index) => {
    const segments = KINDS.filter((k) => (entry.tons[k.id] ?? 0) > 0)
      .map((k) => ({ ...k, tons: entry.tons[k.id]!, share: tallest ? entry.tons[k.id]! / tallest : 0 }));
    const total = totals[index]!;
    return {
      key: entry.key, label: entry.label, name: entry.name, total, segments,
      description: `${entry.name}: ${tonnes(total)} t` +
        (segments.length ? " (" + segments.map((s) => `${s.label} ${tonnes(s.tons)} t`).join(", ") + ")" : ""),
    };
  });
}

export function yearBars(years: { year: string; tons: Tons }[]) {
  return stack(years.map(({ year, tons }) => ({ key: year, label: year, name: year, tons })));
}

const monthNames = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2000, i, 15)));
/** Twelve bars for one calendar year, empty months included so the axis stays January to December. */
export function monthBars(months: { month: string; tons: Tons }[], year: string) {
  const byMonth = new Map(months.filter((m) => m.month.startsWith(year + "-")).map((m) => [m.month, m.tons]));
  return stack(monthNames.map((date, i) => {
    const key = `${year}-${String(i + 1).padStart(2, "0")}`;
    return {
      key,
      label: date.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }),
      name: date.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" }) + " " + year,
      tons: byMonth.get(key) ?? {},
    };
  }));
}

export function presentKinds(entries: { tons: Tons }[]) {
  return KINDS.filter((k) => entries.some((entry) => (entry.tons[k.id] ?? 0) > 0));
}
