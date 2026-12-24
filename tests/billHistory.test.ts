import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  addBillToHistory,
  getBillHistory,
  updateMerchantNameInBillHistory,
} from "../src/lib/billHistory";

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function addBill(code: string, participantId: string, at: number) {
  vi.setSystemTime(at);
  addBillToHistory({ code, participantName: "Bob", participantId });
}

describe("restaurant name in bill history", () => {
  test("saving a name changes only that entry's merchant", () => {
    addBill("AAAAAA", "p1", 1000);
    addBill("BBBBBB", "p2", 2000);
    const [newer, older] = getBillHistory();

    vi.setSystemTime(3000);
    updateMerchantNameInBillHistory("AAAAAA", "Bistro");
    expect(getBillHistory()).toEqual([newer, { ...older, merchant: "Bistro" }]);

    // A later rename replaces it
    updateMerchantNameInBillHistory("AAAAAA", "Trattoria");
    expect(getBillHistory()).toEqual([
      newer,
      { ...older, merchant: "Trattoria" },
    ]);
  });

  test("saving a name never creates an entry", () => {
    updateMerchantNameInBillHistory("AAAAAA", "Bistro");
    expect(getBillHistory()).toEqual([]);
  });

  test("rejoining a bill keeps its saved name", () => {
    addBill("AAAAAA", "p1", 1000);
    updateMerchantNameInBillHistory("AAAAAA", "Bistro");
    addBill("AAAAAA", "p2", 2000);
    expect(getBillHistory()).toEqual([
      {
        code: "AAAAAA",
        participantName: "Bob",
        participantId: "p2",
        createdAt: 2000,
        merchant: "Bistro",
      },
    ]);
  });
});
