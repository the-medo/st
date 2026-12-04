import { useLayoutEffect, useRef } from "react";

/** Anchor to a chart point or the center edge of a calendar cell. The top
 * layer keeps the reading above scroll containers and in the anchor's theme. */
export function ShoppingTooltip({
  id,
  anchor,
  x = 0.5,
  y,
  date,
  value,
  detail,
  dismiss,
}: {
  id: string;
  anchor: HTMLElement;
  x?: number;
  y?: number;
  date: string;
  value: string;
  detail: string;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    tip.showPopover();
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) {
        dismiss();
        return;
      }
      const { width, height } = tip.getBoundingClientRect();
      const center = rect.left + rect.width * x;
      const above = rect.top + rect.height * (y ?? 0);
      const below = rect.top + rect.height * (y ?? 1);
      const flip = above < height + 18;
      const left = Math.max(
        8,
        Math.min(center - width / 2, innerWidth - width - 8),
      );
      const top = flip ? below + 10 : above - height - 10;
      tip.style.left = left + "px";
      tip.style.top =
        Math.max(8, Math.min(top, innerHeight - height - 8)) + "px";
      tip.style.setProperty(
        "--tip-arrow",
        Math.max(12, Math.min(width - 12, center - left)) + "px",
      );
      tip.dataset.side = flip ? "below" : "above";
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !anchor.contains(e.target)) dismiss();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(tip);
    observer.observe(anchor);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("pointerover", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("pointerover", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [anchor, x, y, dismiss]);
  return (
    <div
      ref={ref}
      id={id}
      role="tooltip"
      popover="manual"
      className="shop-tooltip"
    >
      <span className="shop-tip-date">{date}</span>
      <strong>{value}</strong>
      <span className="shop-tip-detail">{detail}</span>
    </div>
  );
}
