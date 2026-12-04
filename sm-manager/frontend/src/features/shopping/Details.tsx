import { useState } from "react";
import { ShoppingBasket } from "lucide-react";
import { asDate, dateLabel } from "../token-activity/calendar";
import {
  day,
  fold,
  itemKey,
  money,
  number,
  type Item,
  type Receipt,
} from "./model";
import { LineChart } from "./Charts";

export function Shot({ src }: { src?: string }) {
  const [failed, setFailed] = useState("");
  return (
    <span className="shop-shot">
      {src && src !== failed ? (
        <img
          loading="lazy"
          decoding="async"
          alt=""
          referrerPolicy="no-referrer"
          src={src}
          onError={() => setFailed(src)}
        />
      ) : (
        <ShoppingBasket aria-hidden="true" size={22} />
      )}
    </span>
  );
}
export function ItemExplorer({
  items,
  selected,
  select,
  open,
}: {
  items: Item[];
  selected: string;
  select: (key: string) => void;
  open: (r: Receipt) => void;
}) {
  const [search, query] = useState(""),
    [sort, setSort] = useState("spend"),
    [limit, setLimit] = useState(40),
    [historyCount, setHistory] = useState(10);
  const visible = items
    .filter((i) => fold(i.name).includes(fold(search)))
    .sort((a, b) =>
      sort === "spend"
        ? b.amount - a.amount
        : b.history.length - a.history.length,
    );
  const item = visible.find((i) => i.key === selected) ?? visible[0],
    history = item?.history ?? [],
    dates = [...new Set(history.map((h) => h.receipt.date))];
  const prices = new Map<
    string,
    { qty: number; amount: number; purchases: number }
  >();
  for (const h of history) {
    const p = prices.get(h.receipt.date) ?? { qty: 0, amount: 0, purchases: 0 };
    p.qty += h.qty;
    p.amount += h.amount;
    p.purchases += 1;
    prices.set(h.receipt.date, p);
  }
  return (
    <div className="shop-split">
      <section className="shop-panel">
        <header>
          <h2>Item explorer</h2>
          <select
            aria-label="Sort items"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="spend">Most spent</option>
            <option value="frequency">Most frequent</option>
          </select>
        </header>
        <input
          className="shop-search"
          type="search"
          aria-label="Find an item"
          placeholder="Find an item…"
          value={search}
          onChange={(e) => {
            query(e.target.value);
            setLimit(40);
          }}
        />
        <div className="shop-list">
          {visible.slice(0, limit).map((i) => (
            <button
              className="shop-choice"
              key={i.key}
              aria-pressed={i === item}
              onClick={() => {
                select(i.key);
                setHistory(10);
              }}
            >
              <Shot src={i.image} />
              <span>
                {i.name}
                <small>{i.category}</small>
              </span>
              <b>{money(i.amount)}</b>
            </button>
          ))}
          {visible.length > limit && (
            <button onClick={() => setLimit(limit + 40)}>
              Show more items
            </button>
          )}
        </div>
      </section>
      {item ? (
        <section className="shop-panel">
          <header className="shop-item-title">
            <Shot src={item.image} />
            <div>
              <small>{item.category}</small>
              <h2>{item.name}</h2>
            </div>
          </header>
          <div className="shop-facts">
            <div>
              <small>Quantity bought</small>
              <strong>
                {number(item.qty)} {item.unit}
              </strong>
            </div>
            <div>
              <small>Weighted avg / {item.unit}</small>
              <strong>{money(item.amount / item.qty)}</strong>
            </div>
            <div>
              <small>Avg buy interval</small>
              <strong>
                {dates.length > 1
                  ? number(
                      (+asDate(dates[0]!) - +asDate(dates.at(-1)!)) /
                        day /
                        (dates.length - 1),
                      1,
                    ) + " days"
                  : "—"}
              </strong>
            </div>
          </div>
          <header>
            <h2>Price history</h2>
            <small>{money(item.amount)} total</small>
          </header>
          <LineChart
            unit={item.unit}
            label={"Price per " + item.unit}
            points={[...prices]
              .reverse()
              .map(([date, p]) => ({
                date,
                value: p.amount / p.qty,
                purchases: p.purchases,
              }))}
          />
          <div className="shop-tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Quantity</th>
                  <th>Kč / {item.unit}</th>
                  <th>Paid</th>
                </tr>
              </thead>
              <tbody>
                {history.slice(0, historyCount).map((h) => (
                  <tr key={h.receipt.id}>
                    <td>
                      <button
                        className="shop-link"
                        onClick={() => open(h.receipt)}
                      >
                        {dateLabel(h.receipt.date, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </button>
                    </td>
                    <td>{number(h.qty)}</td>
                    <td>{number(h.amount / h.qty / 100)}</td>
                    <td>{money(h.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {history.length > historyCount && (
            <button onClick={() => setHistory(historyCount + 30)}>
              More purchases
            </button>
          )}
        </section>
      ) : (
        <p>No items match these filters.</p>
      )}
    </div>
  );
}
const chargeLabels: Record<string, string> = {
  adjustments: "Item adjustments",
  delivery: "Delivery",
  creditsUsed: "Credits used",
  courierTip: "Courier tip",
  fines: "Fines",
  reusableBagsDeposit: "Bag deposit",
  paymentFee: "Payment fee",
  packagingFee: "Packaging",
};
export function PurchaseHistory({
  receipts,
  selected,
  select,
  openItem,
}: {
  receipts: Receipt[];
  selected: string;
  select: (id: string) => void;
  openItem: (key: string) => void;
}) {
  const [limit, setLimit] = useState(40);
  const r = receipts.find((r) => r.id === selected) ?? receipts[0];
  return (
    <div className="shop-split">
      <section className="shop-panel">
        <header>
          <h2>Purchase history</h2>
          <small>{receipts.length} receipts</small>
        </header>
        <div className="shop-list">
          {receipts.slice(0, limit).map((p) => (
            <button
              className="shop-choice"
              key={p.id}
              aria-pressed={p === r}
              onClick={() => select(p.id)}
            >
              <span>
                {p.merchant}
                <small>
                  {dateLabel(p.date, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}{" "}
                  · {p.lines.length} item lines
                </small>
              </span>
              <b>{money(p.total)}</b>
            </button>
          ))}
          {receipts.length > limit && (
            <button onClick={() => setLimit(limit + 40)}>More receipts</button>
          )}
        </div>
      </section>
      {r ? (
        <section className="shop-panel">
          <small>
            Receipt ·{" "}
            {dateLabel(r.date, {
              year: "numeric",
              month: "short",
              day: "numeric",
            })}
          </small>
          <h2>{r.merchant}</h2>
          <div className="shop-list">
            {r.lines.map((l, i) => (
              <div className="shop-row" key={i}>
                <Shot src={l.image} />
                <span>
                  <button
                    className="shop-link"
                    onClick={() => openItem(itemKey(l))}
                  >
                    {l.name}
                  </button>
                  <small>
                    {number(l.qty)} {l.unit} · {money(l.amount / l.qty)} /{" "}
                    {l.unit}
                    {l.package && l.packs
                      ? " · " + number(l.packs) + " × " + l.package
                      : ""}
                  </small>
                </span>
                <b>{money(l.amount)}</b>
              </div>
            ))}
          </div>
          {Object.entries(r.charges)
            .filter(([k, v]) => chargeLabels[k] && v !== 0)
            .map(([k, v]) => (
              <div className="shop-row" key={k}>
                <span>{chargeLabels[k]}</span>
                <b>{money(v)}</b>
              </div>
            ))}
          <div className="shop-row shop-total">
            <strong>Receipt total</strong>
            <strong>{money(r.total)}</strong>
          </div>
        </section>
      ) : (
        <p>No purchases match these filters.</p>
      )}
    </div>
  );
}
