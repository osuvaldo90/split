// Pure cleanup of a receipt scan before it is saved.
// The model is asked for positive amounts only, but receipts print discounts as
// negative lines, and one negative amount would make the whole save fail.

import { MAX_NAME_LENGTH } from "./validation";

interface ScannedReceipt {
  items: Array<{ name: string; price: number; quantity: number }>;
  fees?: Array<{ label: string; amount: number }>;
  discounts?: Array<{ label: string; amount: number }>;
}

interface NormalizedReceipt {
  items: Array<{ name: string; price: number; quantity: number }>;
  /** Fees and whole-bill discounts, ready to save. */
  fees: Array<{ label: string; amount: number; kind: "fee" | "discount" }>;
}

// Higher than for the receipt itself: a wrong tip is easy to miss
const HANDWRITTEN_TIP_CONFIDENCE_THRESHOLD = 0.8;

/** Dollars to integer cents (`|| 0` turns -0 into 0). */
function toCents(dollars: number): number {
  return Math.round(dollars * 100) || 0;
}

/**
 * Convert scanned dollars to cents and make every amount non-negative:
 * negative items and fees become whole-bill discounts, negative discounts
 * become positive, and zero discounts are dropped.
 */
export function normalizeReceipt(receipt: ScannedReceipt): NormalizedReceipt {
  const items: NormalizedReceipt["items"] = [];
  const fees: NormalizedReceipt["fees"] = [];
  const discounts: NormalizedReceipt["fees"] = [];

  function addDiscount(label: string, cents: number) {
    if (cents === 0) return;
    discounts.push({
      // Item names may be longer than a fee label is allowed to be
      label: label.trim().slice(0, MAX_NAME_LENGTH) || "Discount",
      amount: Math.abs(cents),
      kind: "discount",
    });
  }

  for (const item of receipt.items) {
    const price = toCents(item.price);
    if (price < 0) {
      addDiscount(item.name, price);
    } else {
      items.push({ name: item.name, price, quantity: item.quantity });
    }
  }
  for (const fee of receipt.fees ?? []) {
    const amount = toCents(fee.amount);
    if (amount < 0) {
      addDiscount(fee.label, amount);
    } else {
      fees.push({ label: fee.label, amount, kind: "fee" });
    }
  }
  for (const discount of receipt.discounts ?? []) {
    addDiscount(discount.label, toCents(discount.amount));
  }

  return { items, fees: [...fees, ...discounts] };
}

/**
 * The handwritten tip in cents, or null if there is none, it isn't an amount
 * ("CASH") or it's hard to read.
 */
export function handwrittenTipCents(
  tip:
    | { detected: boolean; amount?: number | null; confidence: number }
    | null
    | undefined,
): number | null {
  if (
    !tip?.detected ||
    typeof tip.amount !== "number" ||
    tip.confidence < HANDWRITTEN_TIP_CONFIDENCE_THRESHOLD
  ) {
    return null;
  }
  return toCents(tip.amount);
}
