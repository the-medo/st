import daisy from "../../assets/wren-daisy.svg";
import drooping from "../../assets/wren-drooping.svg";
import wilted from "../../assets/wren-wilted.svg";
import { compact } from "./calendar";

const tonnes = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });

function formatTonnes(value: number) {
  const rounded = tonnes.format(value);
  if (value > 0 && rounded === "0") return "<0.001";
  if (value < 1 && rounded === "1") return "<1";
  return rounded;
}

function balanceDetails(total: number | null, paid: number, tokensPerTonne: number) {
  if (total === null) {
    return { state: "unknown", label: "Still to offset", amount: "—", note: "Loading recorded usage…", flower: null };
  }
  const gap = total - paid * tokensPerTonne;
  if (gap < 0) {
    const covered = -gap;
    return {
      state: "ahead", label: "Ahead of goal", amount: formatTonnes(covered / tokensPerTonne), flower: daisy,
      note: covered === 1 ? "Your next token is covered." : `Your next ${compact.format(covered)} tokens are covered.`,
    };
  }
  if (gap === 0) {
    return { state: "even", label: "On target", amount: "0", note: "Your recorded usage is covered.", flower: null };
  }
  const amount = formatTonnes(gap / tokensPerTonne);
  if (gap < tokensPerTonne) {
    return { state: "short", label: "A little behind", amount, flower: drooping, note: "One tonne would put you ahead." };
  }
  const remaining = formatTonnes((gap - tokensPerTonne) / tokensPerTonne);
  return {
    state: "behind", label: "Behind goal", amount, flower: wilted,
    note: gap === tokensPerTonne ? "One tonne would bring you back to goal." : `One tonne would leave ${remaining} t to cover.`,
  };
}

export function WrenBalance({ total, paid, tokensPerTonne }: { total: number | null; paid: number; tokensPerTonne: number }) {
  const { state, label, amount, flower, note } = balanceDetails(total, paid, tokensPerTonne);
  return (
    <div className="wren-balance" data-state={state}>
      <div className="wren-balance-copy">
        <h2>{label}</h2>
        <strong>{amount} <small>t CO₂e</small></strong>
        <p>{note}</p>
      </div>
      {flower && <img className="wren-flower" src={flower} alt="" />}
    </div>
  );
}
