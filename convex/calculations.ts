// Pure calculation functions for bill splitting
// All prices in cents (integers) to avoid floating point issues

export type TipType = "percent_subtotal" | "percent_total" | "manual";

/**
 * - unset: nobody has set a tip yet
 * - none: set to 0, so there is deliberately no tip
 * - set: any other value, even when the tip rounds to $0.00
 */
export type TipState = "unset" | "none" | "set";

interface SavedTip {
  tipType?: TipType;
  tipValue?: number;
}

/**
 * Read a bill's tip. A new bill tips on items, taxes & fees. A value saved
 * without a type keeps its old meaning, a percentage of items only.
 */
export function readTip({ tipType, tipValue }: SavedTip): {
  tipType: TipType;
  tipState: TipState;
} {
  return {
    tipType:
      tipType ??
      (tipValue === undefined ? "percent_total" : "percent_subtotal"),
    tipState:
      tipValue === undefined ? "unset" : tipValue === 0 ? "none" : "set",
  };
}

/**
 * Calculate each claimant's share of an item price.
 * Uses Math.floor for division, distributes remainder cents to first claimants.
 * Example: $10 (1000 cents) split 3 ways = [334, 333, 333] cents
 */
export function calculateItemShare(
  itemPrice: number,
  claimCount: number,
): number[] {
  if (claimCount <= 0) return [];
  if (claimCount === 1) return [itemPrice];

  const baseShare = Math.floor(itemPrice / claimCount);
  const remainder = itemPrice % claimCount;

  const shares: number[] = [];
  for (let i = 0; i < claimCount; i++) {
    // First `remainder` claimants get an extra cent
    shares.push(baseShare + (i < remainder ? 1 : 0));
  }
  return shares;
}

/**
 * Calculate participant's proportion of the group subtotal.
 * Returns a number between 0 and 1.
 */
export function calculateSubtotalShare(
  participantItemTotal: number,
  groupSubtotal: number,
): number {
  if (groupSubtotal === 0) return 0;
  return participantItemTotal / groupSubtotal;
}

/**
 * Calculate participant's share of tax (proportional to their subtotal share).
 * Rounds to nearest cent.
 */
export function calculateTaxShare(
  participantSubtotal: number,
  groupSubtotal: number,
  totalTax: number,
): number {
  if (groupSubtotal === 0) return 0;
  const proportion = participantSubtotal / groupSubtotal;
  return Math.round(proportion * totalTax);
}

/**
 * Calculate participant's share of tip based on tip type.
 * - percent_subtotal: tipValue% of participant's subtotal
 * - percent_total: tipValue% of (participant's subtotal + tax)
 * - manual: proportional share of manual tip amount based on subtotal ratio
 */
export function calculateTipShare(
  participantSubtotal: number,
  participantTax: number,
  groupSubtotal: number,
  _groupTax: number,
  tipType: TipType,
  tipValue: number,
): number {
  if (tipValue === 0) return 0;

  switch (tipType) {
    case "percent_subtotal":
      // tipValue is a percentage (e.g., 20 for 20%)
      return Math.round((participantSubtotal * tipValue) / 100);

    case "percent_total":
      // tipValue is a percentage applied to subtotal + tax
      return Math.round(
        ((participantSubtotal + participantTax) * tipValue) / 100,
      );

    case "manual":
      // tipValue is a fixed amount in cents; distribute proportionally by subtotal
      if (groupSubtotal === 0) return 0;
      const proportion = participantSubtotal / groupSubtotal;
      return Math.round(proportion * tipValue);

    default:
      return 0;
  }
}

/**
 * Total whole-bill discount to apply: the sum of the discounts (positive
 * cents), capped at the bill's items subtotal so items never go below zero.
 */
export function calculateBillDiscount(
  discounts: { amount: number }[],
  billSubtotal: number,
): number {
  const total = discounts.reduce((sum, d) => sum + d.amount, 0);
  return Math.min(total, billSubtotal);
}

/**
 * Calculate participant's total (subtotal + tax + tip).
 */
export function calculateParticipantTotal(
  subtotal: number,
  tax: number,
  tip: number,
): number {
  return subtotal + tax + tip;
}

/**
 * Distribute a total amount across participants proportionally with remainder handling.
 * Ensures the sum of shares equals the total exactly.
 * Returns an array of amounts in the same order as the proportions array.
 */
export function distributeWithRemainder(
  total: number,
  proportions: number[],
): number[] {
  if (proportions.length === 0) return [];

  const totalProportion = proportions.reduce((sum, p) => sum + p, 0);
  if (totalProportion === 0) {
    // Equal distribution when no proportions
    const equalShare = Math.floor(total / proportions.length);
    const remainder = total % proportions.length;
    return proportions.map((_, i) => equalShare + (i < remainder ? 1 : 0));
  }

  // Calculate initial shares (floor)
  const shares = proportions.map((p) =>
    Math.floor((p / totalProportion) * total),
  );

  // Distribute remainder to those with largest fractional parts
  const remainder = total - shares.reduce((sum, s) => sum + s, 0);
  if (remainder > 0) {
    const fractionalParts = proportions.map((p, i) => ({
      index: i,
      fractional: ((p / totalProportion) * total) % 1,
    }));
    fractionalParts.sort((a, b) => b.fractional - a.fractional);
    for (let i = 0; i < remainder; i++) {
      shares[fractionalParts[i].index]++;
    }
  }

  return shares;
}

export interface LegacyFee {
  _id: "legacy-tax" | "legacy-gratuity";
  label: string;
  amount: number;
  kind?: undefined;
}

/**
 * The bill's fee and discount rows, plus the amounts that old bills saved on
 * the session: the tax (only while there are no fee rows; discounts don't
 * count) and the automatic gratuity.
 */
export function withLegacyFees<T extends { kind?: "fee" | "discount" }>(
  rows: T[],
  session: { tax?: number; gratuity?: number },
): (T | LegacyFee)[] {
  const all: (T | LegacyFee)[] = [...rows];
  if (session.tax && rows.every((row) => row.kind === "discount")) {
    all.push({ _id: "legacy-tax", label: "Tax", amount: session.tax });
  }
  if (session.gratuity) {
    all.push({
      _id: "legacy-gratuity",
      label: "Gratuity",
      amount: session.gratuity,
    });
  }
  return all;
}

/** Whole-bill amounts in cents. */
export interface BillTotals {
  subtotal: number;
  discount: number; // Positive, after the cap
  fees: number;
  tip: number;
  total: number;
}

/**
 * Calculate the whole bill, unclaimed items included. The only place this is
 * worked out, so every screen shows the same number.
 */
export function calculateBill(
  bill: {
    items: { price: number; quantity: number }[];
    /** Fee and discount rows, from `withLegacyFees` */
    fees: { amount: number; kind?: "fee" | "discount" }[];
  } & SavedTip,
): BillTotals {
  const subtotal = bill.items.reduce(
    (sum, item) => sum + item.price * item.quantity,
    0,
  );
  const discount = calculateBillDiscount(
    bill.fees.filter((row) => row.kind === "discount"),
    subtotal,
  );
  const fees = bill.fees
    .filter((row) => row.kind !== "discount")
    .reduce((sum, fee) => sum + fee.amount, 0);

  const { tipType } = readTip(bill);
  const tipValue = bill.tipValue ?? 0;
  const tip =
    tipType === "manual"
      ? tipValue
      : calculateTipShare(subtotal, fees, subtotal, fees, tipType, tipValue);

  return {
    subtotal,
    discount,
    fees,
    tip,
    total: subtotal - discount + fees + tip,
  };
}

/** What one person has claimed, or everything nobody has. */
export interface BillPart {
  subtotal: number; // Cents
  /** Items claimed, counting a shared item as a fraction */
  itemCount: number;
}

/**
 * Split the whole bill's discount, fees and tip over the parts, which must
 * cover every item. The last part is what nobody has claimed. The parts'
 * totals add up to `bill.total` exactly.
 */
export function splitBill(
  bill: BillTotals,
  feeAmounts: number[],
  tipType: TipType,
  parts: BillPart[],
): Omit<BillTotals, "subtotal">[] {
  // When every item is free, split as if they all cost the same
  const weights: number[] = parts.map((part) =>
    bill.subtotal > 0 ? part.subtotal : part.itemCount,
  );
  // Without any items, the fees and tip aren't anyone's yet
  if (!weights.some((weight) => weight > 0)) weights[weights.length - 1] = 1;

  const fees = parts.map(() => 0);
  for (const amount of feeAmounts) {
    distributeWithRemainder(amount, weights).forEach((share, i) => {
      fees[i] += share;
    });
  }
  const discounts = distributeWithRemainder(bill.discount, weights);
  const tips = distributeWithRemainder(
    bill.tip,
    tipType === "percent_total"
      ? parts.map((part, i) => part.subtotal + fees[i])
      : weights,
  );

  return parts.map((part, i) => ({
    discount: discounts[i],
    fees: fees[i],
    tip: tips[i],
    total: part.subtotal - discounts[i] + fees[i] + tips[i],
  }));
}
