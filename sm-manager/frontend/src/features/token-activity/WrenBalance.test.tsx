import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WrenBalance } from "./WrenBalance";

test("the flower changes at exact token thresholds before rounding the displayed tonnes", () => {
  const rate = 5_000_000_000;
  function balance(total: number | null) {
    return renderToStaticMarkup(<WrenBalance total={total} paid={1} tokensPerTonne={rate} />);
  }
  expect(balance(null)).toContain('data-state="unknown"');
  expect(balance(rate - 1)).toContain("Your next token is covered.");
  expect(balance(rate)).toContain('data-state="even"');
  expect(balance(rate + 1)).toContain('data-state="short"');
  expect(balance(2 * rate - 1)).toContain('data-state="short"');
  expect(balance(2 * rate)).toContain('data-state="behind"');
  expect(balance(2 * rate)).toContain("One tonne would bring you back to goal.");
  expect(balance(2 * rate + 1)).toContain('data-state="behind"');
});
