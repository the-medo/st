import type { CSSProperties } from "react";
import { agents, dateLabel, exact, sum, type Counts, type DateRange } from "./calendar";

export function TokenTooltip({ id, start, end, counts, style, chart = false }: DateRange & {
  id: string;
  counts: Counts;
  style: CSSProperties;
  chart?: boolean;
}) {
  return (
    <div role="tooltip" id={id} className={"token-tooltip" + (chart ? " token-chart-tooltip" : "")} style={style}>
      <strong>
        {start !== end && dateLabel(start) + " – "}
        {dateLabel(end, { month: "short", day: "numeric", year: "numeric" })}
      </strong>
      {agents.map(agent => (
        <div key={agent.id}>
          <span><i className={"token-dot " + agent.id} />{agent.name}</span>
          <b>{exact.format(counts[agent.id])}</b>
        </div>
      ))}
      <div className="token-tooltip-total"><span>Total</span><b>{exact.format(sum(counts))}</b></div>
    </div>
  );
}
