/** Format a discount (positive cents) as "-$20.00", or "$0.00" when zero. */
export function formatDiscount(cents: number): string {
  return `${cents > 0 ? "-" : ""}$${(cents / 100).toFixed(2)}`;
}
