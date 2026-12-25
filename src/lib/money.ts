import type { TipState } from "../../convex/calculations";

/** Format a discount (positive cents) as "-$20.00", or "$0.00" when zero. */
export function formatDiscount(cents: number): string {
  return `${cents > 0 ? "-" : ""}$${(cents / 100).toFixed(2)}`;
}

/** Format cents as "$20.00". */
export function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Format a tip so one that nobody has set can't be mistaken for $0.00. */
export function formatTip(state: TipState, cents: number): string {
  if (state === "unset") return "Not set yet";
  if (state === "none") return "No tip";
  return formatMoney(cents);
}
