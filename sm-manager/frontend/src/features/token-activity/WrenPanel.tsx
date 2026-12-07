import "./wren.css";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Sprout } from "lucide-react";
import { Link, useLocation } from "react-router";
import wrenLogo from "../../assets/wren.svg";
import { api, usePoll } from "../../lib/api";
import { isWorkmode, withWorkmode } from "../../lib/workmode";
import { compact, dateLabel } from "./calendar";
import { WrenBalance } from "./WrenBalance";

type Price = { amount: number; currency: string };
type Receipt = Price & { day: string; invoiceEurCents: number | null };
export type WrenSummary = {
  connected: boolean;
  pending: boolean;
  tokensPerTonne: number;
  history: Receipt[];
  token: string;
};
type Quote = Price & { id: string };
const quantity = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });

function money({ amount, currency }: Price) {
  const format = new Intl.NumberFormat("en-GB", { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amount / 10 ** digits);
}

function paidEuros(receipt: Receipt) {
  return receipt.invoiceEurCents ?? (receipt.currency === "EUR" ? receipt.amount : null);
}

const euros = new Intl.NumberFormat("en-GB", { style: "currency", currency: "EUR" });
function eurPrice(cents: number) {
  return euros.format(cents / 100);
}

/** S.T.'s own token offsets: the local ledger and whether a payment awaits its receipt. */
export function useWrenOffsets() {
  const poll = usePoll<WrenSummary>("/api/wren", 3600000, true, "when-stale");
  const { data, refresh } = poll;
  useEffect(() => {
    if (!data?.pending) return;
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [data?.pending, refresh]);
  return poll;
}

/** The one-tonne card purchase: quote, confirm, and the receipt check after a lost response. */
export function WrenOffsetAction({ data, refresh, onRecorded }: {
  data: WrenSummary;
  refresh: () => void;
  onRecorded?: () => void;
}) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef(false);

  async function order(confirm: boolean) {
    if (active.current || (confirm && !quote)) return;
    active.current = true;
    setBusy(true);
    setMessage("");
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SM-Token": data.token },
      body: JSON.stringify(confirm ? { quote: quote!.id } : {}),
      signal: AbortSignal.timeout(45000),
    };
    try {
      if (confirm) {
        const result = await api<{ state: "paid" | "pending" }>("/api/wren/offset", options);
        setQuote(null);
        if (result.state === "paid") {
          setMessage("One tonne recorded.");
          onRecorded?.();
        } else setMessage("Waiting for Wren’s receipt.");
        refresh();
      } else {
        setQuote(await api<Quote>("/api/wren/quote", options));
      }
    } catch (cause) {
      setQuote(null);
      setMessage(cause instanceof Error ? cause.message : "Could not reach Wren.");
      refresh();
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return <>
    {data.pending ? <div className="wren-action">
      <p>Payment awaiting a receipt. Check its status before placing another order.</p>
      <button onClick={refresh} className="wren-buy">Check receipt</button>
    </div> : quote ? <div className="wren-action">
      <p>Charge your saved Wren card for 1 tonne through Wren Classic?</p>
      <button className="wren-buy" disabled={busy} onClick={() => void order(true)}>
        {busy ? "Submitting…" : "Confirm " + money(quote)}
      </button>
      <button className="wren-cancel" disabled={busy} onClick={() => setQuote(null)}>Cancel</button>
    </div> : data.connected ? <button className="wren-buy" disabled={busy} onClick={() => void order(false)}>
      {busy ? "Getting price…" : "Offset 1 tonne"}
    </button> : <p>Connect your Wren account with <code>python3 -m sm_manager.wren connect</code>.</p>}
    <div role="status">{message}</div>
  </>;
}

export function WrenPanel({ total }: { total: number | null }) {
  const { data, error, refresh } = useWrenOffsets();
  const location = useLocation();
  const paid = data?.history.length ?? 0;
  const euroAmounts = (data?.history ?? []).map(paidEuros).filter((amount) => amount !== null);
  const missingEuros = paid - euroAmounts.length;
  const euroTotal = euroAmounts.reduce((total, cents) => total + cents, 0);
  return (
    <aside className="wren-panel" aria-label="Wren carbon offsets">
      <Link className="wren-logo-link" to={withWorkmode("/wren", isWorkmode(location.search))}
        aria-label="Wren: all offsets and projects">
        <img className="wren-logo" src={wrenLogo} alt="" width="104" height="23" />
        <ArrowUpRight size={18} aria-hidden="true" />
      </Link>
      {error && <p role="alert">{error} <button className="wren-link" onClick={refresh}>Refresh</button></p>}
      {data ? <>
        <WrenBalance total={total} paid={paid} tokensPerTonne={data.tokensPerTonne} />
        <WrenOffsetAction data={data} refresh={refresh} />
        <dl className="wren-totals">
          <div className="wren-offset-achieved">
            <dt>Already offset{paid > 0 && <Sprout size={24} aria-hidden="true" />}</dt>
            <dd>{quantity.format(paid)} <small>t CO₂e</small></dd>
          </div>
          <div className="wren-offset-cost">
            <dt>{missingEuros ? "Confirmed in EUR" : "Total paid"}</dt>
            <dd>{missingEuros && !euroAmounts.length ? "—" : eurPrice(euroTotal)}</dd>
          </div>
        </dl>
        <section className="wren-history" aria-label="Offset history">
          <h3>Offset history</h3>
          {paid ? <ul>{data.history.map((item, index) => {
            const cents = paidEuros(item);
            return <li key={item.day + "-" + index}>
              <time dateTime={item.day}>{dateLabel(item.day, { day: "numeric", month: "short", year: "numeric" })}</time>
              <span title={item.invoiceEurCents != null ? "Wren invoice line total, including fees" : undefined}>
                1 t · {cents === null ? `EUR unavailable (Wren reports ${money(item)})` : eurPrice(cents)}
              </span>
            </li>;
          })}</ul> : <p>No offsets recorded yet.</p>}
        </section>
        <p className="wren-policy">All-time goal · 1 tonne per {compact.format(data.tokensPerTonne)} tokens</p>
      </> : !error && <p>Loading offsets…</p>}
    </aside>
  );
}
