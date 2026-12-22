import { convexTest, type TestConvex } from "convex-test";
import { describe, it, expect } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";

type T = TestConvex<typeof schema>;

/**
 * Seed a bill. Each item is [price, claimant indexes]; participant 0 is the
 * host. Rows are inserted directly, so `fees` can lack `kind` like old data.
 */
async function seed(
  t: T,
  bill: {
    people?: number;
    items?: [number, number[]][];
    fees?: Pick<Doc<"fees">, "amount" | "kind">[];
    session?: Partial<Doc<"sessions">>;
  },
) {
  return await t.run(async (ctx) => {
    const sessionId = await ctx.db.insert("sessions", {
      code: "ABC123",
      hostName: "P0",
      createdAt: 1,
      ...bill.session,
    });
    const people = [];
    for (let i = 0; i < (bill.people ?? 2); i++) {
      people.push(
        await ctx.db.insert("participants", {
          sessionId,
          name: `P${i}`,
          isHost: i === 0,
          joinedAt: i,
        }),
      );
    }
    for (const [price, claimants] of bill.items ?? []) {
      const itemId = await ctx.db.insert("items", {
        sessionId,
        name: "Item",
        price,
        quantity: 1,
      });
      for (const i of claimants) {
        await ctx.db.insert("claims", {
          sessionId,
          itemId,
          participantId: people[i],
        });
      }
    }
    for (const fee of bill.fees ?? []) {
      await ctx.db.insert("fees", { sessionId, label: "Row", ...fee });
    }
    return { sessionId, people };
  });
}

async function totalsFor(bill: Parameters<typeof seed>[1]) {
  const t = convexTest(schema);
  const { sessionId } = await seed(t, bill);
  return await t.query(api.participants.getTotals, { sessionId });
}

const discount = (amount: number) => ({ amount, kind: "discount" as const });
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

describe("getTotals with discounts", () => {
  it("splits a discount in proportion to claimed subtotals", async () => {
    const totals = await totalsFor({
      items: [
        [3000, [0]],
        [1000, [1]],
      ],
      fees: [{ amount: 400, kind: "fee" }, discount(2000)],
    });
    expect(totals.participants.map((p) => p.discount)).toEqual([1500, 500]);
    expect(totals.participants.map((p) => p.tax)).toEqual([300, 100]);
    expect(totals.participants.map((p) => p.total)).toEqual([1800, 600]);
    expect(totals.totalDiscount).toBe(2000);
    expect(totals.totalTax).toBe(400);
    expect(totals.fees).toEqual([{ label: "Row", amount: 400 }]);
  });

  it("sums exactly to the cent when it doesn't divide evenly", async () => {
    const totals = await totalsFor({
      people: 3,
      items: [[1000, [0, 1, 2]]],
      fees: [discount(100), discount(101)],
    });
    expect(totals.totalDiscount).toBe(201);
    expect(sum(totals.participants.map((p) => p.discount))).toBe(201);
    expect(sum(totals.participants.map((p) => p.total))).toBe(799);
  });

  it("caps the summed discounts at the items subtotal", async () => {
    const totals = await totalsFor({
      people: 3,
      items: [
        [1001, [0, 1, 2]],
        [333, [1]],
      ],
      fees: [{ amount: 150, kind: "fee" }, discount(1000), discount(1000)],
    });
    expect(totals.totalDiscount).toBe(1334);
    for (const p of totals.participants) {
      expect(p.discount).toBe(p.subtotal);
      expect(p.total).toBe(p.tax);
    }
  });

  it("never discounts anyone below zero just under the cap", async () => {
    const totals = await totalsFor({
      people: 3,
      items: [
        [1, [0]],
        [1, [1]],
        [998, [2]],
      ],
      fees: [discount(999)],
    });
    expect(sum(totals.participants.map((p) => p.discount))).toBe(999);
    for (const p of totals.participants) {
      expect(p.discount).toBeLessThanOrEqual(p.subtotal);
    }
  });

  it("discards the unclaimed items' share of the discount", async () => {
    const totals = await totalsFor({
      items: [
        [1000, [0]],
        [3000, []],
      ],
      fees: [discount(800)],
    });
    expect(totals.participants.map((p) => p.discount)).toEqual([200, 0]);
    expect(totals.participants.map((p) => p.total)).toEqual([800, 0]);
  });

  it("applies nothing when the bill has no items", async () => {
    const totals = await totalsFor({ fees: [discount(2000)] });
    expect(totals.totalDiscount).toBe(0);
    expect(totals.participants.map((p) => p.total)).toEqual([0, 0]);
  });

  it.each([
    ["percent_subtotal", 20, 800],
    ["percent_total", 20, 880], // 20% of subtotal + fees
    ["manual", 700, 700],
  ] as const)(
    "bases a %s tip on pre-discount amounts",
    async (tipType, tipValue, tip) => {
      const totals = await totalsFor({
        items: [[4000, [0]]],
        fees: [{ amount: 400, kind: "fee" }, discount(1000)],
        session: { tipType, tipValue },
      });
      expect(totals.participants[0].tip).toBe(tip);
      expect(totals.participants[0].total).toBe(4000 - 1000 + 400 + tip);
    },
  );

  it("keeps a legacy session's tax when only a discount is added", async () => {
    const totals = await totalsFor({
      items: [[4000, [0]]],
      fees: [discount(1000)],
      session: { tax: 320 },
    });
    expect(totals.fees).toEqual([{ label: "Tax", amount: 320 }]);
    expect(totals.participants[0].tax).toBe(320);
    expect(totals.participants[0].total).toBe(3320);
  });

  it("treats existing rows without a kind as fees", async () => {
    const totals = await totalsFor({
      items: [[4000, [0]]],
      fees: [{ amount: 250 }],
      session: { tax: 320 },
    });
    expect(totals.totalTax).toBe(250);
    expect(totals.totalDiscount).toBe(0);
    expect(totals.participants[0].total).toBe(4250);
  });
});

describe("fee mutations with discounts", () => {
  const coupon = { label: "Coupon", amount: 2000, kind: "discount" as const };

  it("lets the host add, edit and remove a discount", async () => {
    const t = convexTest(schema);
    const { sessionId, people } = await seed(t, {});
    const participantId = people[0];
    const list = () => t.query(api.fees.listBySession, { sessionId });

    const feeId = await t.mutation(api.fees.add, {
      sessionId,
      participantId,
      ...coupon,
    });
    expect(await list()).toMatchObject([coupon]);

    await t.mutation(api.fees.update, { feeId, participantId, amount: 1500 });
    expect(await list()).toMatchObject([{ ...coupon, amount: 1500 }]);

    await t.mutation(api.fees.remove, { feeId, participantId });
    expect(await list()).toEqual([]);
  });

  it("bulk-adds fees and discounts, replacing existing rows", async () => {
    const t = convexTest(schema);
    const { sessionId, people } = await seed(t, { fees: [discount(5)] });
    await t.mutation(api.fees.addBulk, {
      sessionId,
      participantId: people[0],
      fees: [{ label: "Tax", amount: 100 }, coupon],
    });
    const rows = await t.query(api.fees.listBySession, { sessionId });
    expect(rows).toMatchObject([{ label: "Tax", amount: 100 }, coupon]);
    expect(rows[0].kind).toBeUndefined();
  });

  it("rejects guests and hosts of other sessions", async () => {
    const t = convexTest(schema);
    const { sessionId, people } = await seed(t, {});
    const other = await seed(t, {});
    await expect(
      t.mutation(api.fees.add, {
        sessionId,
        participantId: people[1],
        ...coupon,
      }),
    ).rejects.toThrow("Only the host can add fees");
    await expect(
      t.mutation(api.fees.add, {
        sessionId,
        participantId: other.people[0],
        ...coupon,
      }),
    ).rejects.toThrow("Participant not in this session");
  });

  it("rejects negative amounts on add, bulk add and update", async () => {
    const t = convexTest(schema);
    const { sessionId, people } = await seed(t, {});
    const participantId = people[0];
    const negative = { ...coupon, amount: -1 };
    const message = "Discount amount cannot be negative";

    await expect(
      t.mutation(api.fees.add, { sessionId, participantId, ...negative }),
    ).rejects.toThrow(message);
    await expect(
      t.mutation(api.fees.addBulk, {
        sessionId,
        participantId,
        fees: [negative],
      }),
    ).rejects.toThrow(message);
    const feeId = await t.mutation(api.fees.add, {
      sessionId,
      participantId,
      ...coupon,
    });
    await expect(
      t.mutation(api.fees.update, { feeId, participantId, amount: -1 }),
    ).rejects.toThrow(message);
  });
});
