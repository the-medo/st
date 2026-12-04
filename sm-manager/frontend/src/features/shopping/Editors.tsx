import { useState } from "react";
import { fold, type Categories } from "./model";

export type Save = (path: string, data: unknown) => Promise<void>;
function fail(e: unknown) {
  return e instanceof Error ? e.message : "Could not save changes.";
}
export function CategoryEditor({
  model,
  save,
}: {
  model: Categories;
  save: Save;
}) {
  const [picked, pick] = useState(model.categories[0]?.id ?? "other"),
    [name, setName] = useState(""),
    [match, setMatch] = useState(""),
    [draft, setDraft] = useState<string | null>(null),
    [msg, message] = useState(""),
    [busy, setBusy] = useState(false);
  const json = draft ?? JSON.stringify(model, null, 2);
  const cat =
    model.categories.find((c) => c.id === picked) ?? model.categories[0]!;
  async function commit(doc: Categories, note: string, selectId?: string) {
    setBusy(true);
    try {
      await save("categories", doc);
      if (selectId) pick(selectId);
      message(note);
      setDraft(null);
      setName("");
      setMatch("");
    } catch (e) {
      message(fail(e));
    } finally {
      setBusy(false);
    }
  }
  function create() {
    const base =
      fold(name.trim())
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "category";
    let id = base,
      n = 1;
    while (model.categories.some((c) => c.id === id)) id = base + "-" + ++n;
    void commit(
      {
        ...model,
        categories: [...model.categories, { id, name: name.trim() }],
      },
      "Category added.",
      id,
    );
  }
  return (
    <div className="shop-split">
      <section className="shop-panel">
        <h2>Categories</h2>
        <p className="shop-muted">Across all merchants</p>
        <div className="shop-list">
          {model.categories.map((c) => (
            <button
              className="shop-choice"
              aria-pressed={c.id === cat.id}
              key={c.id}
              onClick={() => {
                pick(c.id);
                setName("");
                message("");
              }}
            >
              {c.name}
            </button>
          ))}
        </div>
      </section>
      <section className="shop-panel">
        <h2>{cat.name}</h2>
        <fieldset disabled={busy} className="shop-fields">
          <label>
            Category name
            <input
              placeholder={cat.name}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="shop-actions">
            <button
              disabled={!name.trim()}
              onClick={() =>
                void commit(
                  {
                    ...model,
                    categories: model.categories.map((c) =>
                      c.id === cat.id ? { ...c, name: name.trim() } : c,
                    ),
                  },
                  "Category renamed.",
                )
              }
            >
              Rename
            </button>
            <button disabled={!name.trim()} onClick={create}>
              Create new category
            </button>
          </div>
        </fieldset>
        <h3>Matching rules</h3>
        <p className="shop-muted">
          The first matching name rule categorizes past and future items that
          have no assigned category.
        </p>
        <fieldset disabled={busy} className="shop-fields">
          <label>
            Item name contains
            <input
              placeholder="e.g. Star Wars"
              maxLength={160}
              value={match}
              onChange={(e) => setMatch(e.target.value)}
            />
          </label>
          <button
            disabled={!match.trim()}
            onClick={() =>
              void commit(
                {
                  ...model,
                  rules: [
                    { contains: match.trim(), categoryId: cat.id },
                    ...model.rules.filter(
                      (r) => fold(r.contains) !== fold(match.trim()),
                    ),
                  ],
                },
                "Matching rule saved.",
              )
            }
          >
            Assign to {cat.name}
          </button>
        </fieldset>
        <div className="shop-list">
          {model.rules
            .filter((r) => r.categoryId === cat.id)
            .map((r) => (
              <div className="shop-row" key={r.contains}>
                <span>{r.contains}</span>
                <button
                  className="shop-link"
                  disabled={busy}
                  onClick={() =>
                    void commit(
                      { ...model, rules: model.rules.filter((v) => v !== r) },
                      "Rule removed.",
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
        </div>
        <details>
          <summary>Shared rules for S.T. agents</summary>
          <label>
            Category definitions
            <textarea
              value={json}
              onChange={(e) => setDraft(e.target.value)}
              rows={10}
            />
          </label>
          <button
            disabled={busy}
            onClick={() => {
              try {
                const doc = JSON.parse(json);
                void commit(doc, "Shared rules saved.");
              } catch {
                message("Invalid JSON.");
              }
            }}
          >
            Apply rules
          </button>
        </details>
        <p role="status">{msg}</p>
      </section>
    </div>
  );
}
const blank = () => ({
  name: "",
  qty: "1",
  unit: "pc",
  price: "",
  categoryId: "other",
});
export function PurchaseForm({
  model,
  today,
  save,
  close,
}: {
  model: Categories;
  today: string;
  save: Save;
  close: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID()),
    [merchant, setMerchant] = useState(""),
    [date, setDate] = useState(today),
    [lines, setLines] = useState([blank()]),
    [itemized, setItemized] = useState(true),
    [total, setTotal] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  function edit(i: number, field: keyof ReturnType<typeof blank>, v: string) {
    setLines((prev) =>
      prev.map((row, j) => (j === i ? { ...row, [field]: v } : row)),
    );
  }
  return (
    <form
      className="shop-panel shop-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await save("purchases", {
            id,
            merchant,
            date,
            total,
            lines: itemized ? lines : [],
          });
          close();
        } catch (e) {
          setError(fail(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <header>
        <h2>Add purchase</h2>
        <button type="button" onClick={close}>
          Close
        </button>
      </header>
      <fieldset disabled={busy}>
        <div className="shop-fields">
          <label>
            Merchant
            <input
              required
              maxLength={120}
              value={merchant}
              onChange={(e) => setMerchant(e.target.value)}
              placeholder="IKEA, card shop…"
            />
          </label>
          <label>
            Purchase date
            <input
              required
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label>
            Details
            <select
              value={itemized ? "items" : "total"}
              onChange={(e) => setItemized(e.target.value === "items")}
            >
              <option value="items">Itemized receipt</option>
              <option value="total">Total only</option>
            </select>
          </label>
        </div>
        {itemized ? (
          <>
            {lines.map((l, i) => (
              <div className="shop-fields shop-form-line" key={i}>
                <label>
                  Item
                  <input
                    required
                    maxLength={240}
                    value={l.name}
                    onChange={(e) => edit(i, "name", e.target.value)}
                  />
                </label>
                <label>
                  Quantity
                  <input
                    required
                    type="number"
                    step="any"
                    min=".000001"
                    value={l.qty}
                    onChange={(e) => edit(i, "qty", e.target.value)}
                  />
                </label>
                <label>
                  Unit
                  <input
                    required
                    maxLength={24}
                    value={l.unit}
                    onChange={(e) => edit(i, "unit", e.target.value)}
                  />
                </label>
                <label>
                  Price / unit (Kč)
                  <input
                    required
                    type="number"
                    min="0"
                    step=".01"
                    value={l.price}
                    onChange={(e) => edit(i, "price", e.target.value)}
                  />
                </label>
                <label>
                  Category
                  <select
                    value={l.categoryId}
                    onChange={(e) => edit(i, "categoryId", e.target.value)}
                  >
                    {model.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id === "other" ? "Use matching rules" : c.name}
                      </option>
                    ))}
                  </select>
                </label>
                {lines.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setLines(lines.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            <button type="button" onClick={() => setLines([...lines, blank()])}>
              + Add item
            </button>
          </>
        ) : (
          <label>
            Total paid (Kč)
            <input
              required
              type="number"
              min="0"
              step=".01"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
            />
          </label>
        )}
        <button className="shop-primary" type="submit">
          {busy ? "Saving…" : "Save purchase"}
        </button>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
