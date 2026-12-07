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

test("the unpaid meter fills toward one tonne and stays full beyond it", () => {
  const rate = 5_000_000_000;
  function meter(total: number | null) {
    const html = renderToStaticMarkup(<WrenBalance total={total} paid={1} tokensPerTonne={rate} />);
    return html.includes('role="meter"') ? html.match(/aria-valuenow="([^"]+)"/)![1] : null;
  }
  expect(meter(null)).toBeNull();
  expect(meter(rate - 1)).toBeNull();
  expect(meter(rate)).toBeNull();
  expect(meter(rate + rate / 4)).toBe("0.25");
  expect(meter(2 * rate)).toBe("1");
  expect(meter(5 * rate)).toBe("1");
  expect(renderToStaticMarkup(<WrenBalance total={rate * 1.25} paid={1} tokensPerTonne={rate} />))
    .toContain('aria-valuetext="0.25 of 1 t unpaid"');
});
