import { describe, it, expect } from "vitest";
import { normalizeReceipt } from "./receiptNormalizer";
import { E2E_RECEIPT_RESULT } from "./e2eReceipt";

const burger = { name: "Burger", price: 12.5, quantity: 1 };

describe("normalizeReceipt", () => {
  it("converts a normal receipt to cents unchanged", () => {
    expect(normalizeReceipt(E2E_RECEIPT_RESULT)).toEqual({
      items: [
        { name: "Margherita Pizza", price: 1850, quantity: 1 },
        { name: "Caesar Salad", price: 1200, quantity: 1 },
        { name: "Lemonade", price: 425, quantity: 1 },
      ],
      fees: [{ label: "Sales Tax", amount: 275, kind: "fee" }],
    });
  });

  it("keeps discounts when there are no fees", () => {
    const result = normalizeReceipt({
      items: [burger],
      fees: [],
      discounts: [{ label: "$20 Coupon", amount: 20 }],
    });
    expect(result.fees).toEqual([
      { label: "$20 Coupon", amount: 2000, kind: "discount" },
    ]);
  });

  it("turns negative items and fees into discounts, after the fees", () => {
    const result = normalizeReceipt({
      items: [burger, { name: "Promo", price: -5, quantity: 1 }],
      fees: [
        { label: "Member Savings", amount: -1.25 },
        { label: "Tax", amount: 1 },
      ],
      discounts: [],
    });
    expect(result).toEqual({
      items: [{ name: "Burger", price: 1250, quantity: 1 }],
      fees: [
        { label: "Tax", amount: 100, kind: "fee" },
        { label: "Promo", amount: 500, kind: "discount" },
        { label: "Member Savings", amount: 125, kind: "discount" },
      ],
    });
  });

  it("makes negative discounts positive and drops zero ones", () => {
    const result = normalizeReceipt({
      items: [],
      fees: [],
      discounts: [
        { label: "10% Off", amount: -3.33 },
        { label: "Nothing", amount: 0 },
        { label: "Under a cent", amount: -0.001 },
      ],
    });
    expect(result.fees).toEqual([
      { label: "10% Off", amount: 333, kind: "discount" },
    ]);
  });

  it("keeps free items at 0, never -0", () => {
    const result = normalizeReceipt({
      items: [
        { name: "Comped dessert", price: 0, quantity: 1 },
        { name: "Rounding", price: -0.001, quantity: 1 },
      ],
    });
    expect(result.items.map((i) => i.price)).toEqual([0, 0]);
    expect(result.fees).toEqual([]);
  });

  it("gives discounts a label the fees table accepts", () => {
    const result = normalizeReceipt({
      items: [
        { name: "x".repeat(200), price: -1, quantity: 1 },
        { name: "  ", price: -1, quantity: 1 },
      ],
    });
    expect(result.fees.map((f) => f.label)).toEqual([
      "x".repeat(100),
      "Discount",
    ]);
  });
});
