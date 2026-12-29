import { convexTest } from "convex-test";
import { describe, it, expect } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  calculateBill,
  readTip,
  splitBill,
  withLegacyFees,
} from "./calculations";

type Tip = Pick<Doc<"sessions">, "tipType" | "tipValue">;

interface Bill {
  /** Names in join order; the first is the host. */
  people?: string[];
  /** Names from `people` the host added who haven't joined. */
  notJoined?: string[];
  items?: { price: number; quantity?: number; by?: string[] }[];
  fees?: { amount: number; kind?: "fee" | "discount" }[];
  session?: Partial<Doc<"sessions">>;
}

const discount = (amount: number) => ({ amount, kind: "discount" as const });
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

/**
 * Seeds the bill directly (so it can look like an old one) and returns what
 * Totals gets, plus the whole bill as Tax & Tip works it out.
 */
async function totalsFor(bill: Bill) {
  const t = convexTest(schema);
  const sessionId = await t.run(async (ctx) => {
    const sessionId = await ctx.db.insert("sessions", {
      code: "ABC123",
      hostName: "Host",
      createdAt: 1,
      ...bill.session,
    });
    const people = new Map();
    for (const [i, name] of (bill.people ?? ["Ann", "Bob", "Cy"]).entries()) {
      const id = await ctx.db.insert("participants", {
        sessionId,
        name,
        isHost: i === 0,
        joinedAt: i,
        ...(bill.notJoined?.includes(name) ? { addedByHost: true } : {}),
      });
      people.set(name, id);
    }
    for (const { price, quantity = 1, by = [] } of bill.items ?? []) {
      const itemId = await ctx.db.insert("items", {
        sessionId,
        name: "Item",
        price,
        quantity,
      });
      for (const name of by) {
        const participantId = people.get(name);
        await ctx.db.insert("claims", { sessionId, itemId, participantId });
      }
    }
    for (const fee of bill.fees ?? []) {
      await ctx.db.insert("fees", { sessionId, label: "Row", ...fee });
    }
    return sessionId;
  });

  const totals = await t.query(api.participants.getTotals, { sessionId });
  const session = (await t.query(api.sessions.get, { id: sessionId }))!;
  const taxTip = calculateBill({
    items: await t.query(api.items.listBySession, { sessionId }),
    fees: withLegacyFees(
      await t.query(api.fees.listBySession, { sessionId }),
      session,
    ),
    tipType: session.tipType,
    tipValue: session.tipValue,
  });
  expect(totals.wholeBill).toBe(taxTip.total);
  return { ...totals, taxTip };
}

const all = ["Ann", "Bob", "Cy"];
/** Three-way splits that don't divide evenly, plus a fee and a discount. */
const uneven: Bill = {
  items: [
    { price: 1000, by: all },
    { price: 1637, by: ["Ann", "Bob"] },
    { price: 851, by: ["Cy"] },
  ],
  fees: [{ amount: 277 }, { amount: 100 }, discount(500)],
};
const UNEVEN_ITEMS = 3488;
const UNEVEN_BEFORE_TIP = UNEVEN_ITEMS + 377 - 500;

describe("readTip", () => {
  it.each<[string, Tip, string, string]>([
    ["a new bill", {}, "percent_total", "unset"],
    ["cleared %", { tipType: "percent_subtotal" }, "percent_subtotal", "unset"],
    ["cleared $", { tipType: "manual" }, "manual", "unset"],
    ["0%", { tipType: "percent_total", tipValue: 0 }, "percent_total", "none"],
    ["$0", { tipType: "manual", tipValue: 0 }, "manual", "none"],
    ["0 without a type", { tipValue: 0 }, "percent_subtotal", "none"],
    ["20 without a type", { tipValue: 20 }, "percent_subtotal", "set"],
    ["$25", { tipType: "manual", tipValue: 2500 }, "manual", "set"],
  ])("%s", (_name, saved, tipType, tipState) => {
    expect(readTip(saved)).toEqual({ tipType, tipState });
  });
});

describe("tip states in getTotals", () => {
  it.each<[string, Tip, string, number]>([
    ["not set", {}, "unset", 0],
    [
      "an old bill saved as 0",
      { tipType: "percent_subtotal", tipValue: 0 },
      "none",
      0,
    ],
    // 20% of $34.88 items + $3.77 fees
    [
      "20% with the switch on",
      { tipType: "percent_total", tipValue: 20 },
      "set",
      773,
    ],
    // 20% of the items, as before this was a switch
    [
      "an old 20% on subtotal",
      { tipType: "percent_subtotal", tipValue: 20 },
      "set",
      698,
    ],
    ["a dollar amount", { tipType: "manual", tipValue: 1000 }, "set", 1000],
  ])("%s", async (_name, session, tipState, tip) => {
    const totals = await totalsFor({ ...uneven, session });
    expect(totals.tipState).toBe(tipState);
    expect(sum(totals.participants.map((p) => p.tip))).toBe(tip);
    expect(totals.wholeBill).toBe(UNEVEN_BEFORE_TIP + tip);
    expect(sum(totals.participants.map((p) => p.total))).toBe(totals.wholeBill);
    expect(totals.claimedSoFar).toBe(totals.wholeBill);
  });

  it("a tip that rounds to $0.00 is still set", async () => {
    const totals = await totalsFor({
      items: [{ price: 50, by: ["Ann"] }],
      session: { tipType: "percent_total", tipValue: 0.5 },
    });
    expect(totals.tipState).toBe("set");
    expect(totals.taxTip.tip).toBe(0);
  });

  it("keeps every field an open old page reads when not set", async () => {
    const totals = await totalsFor({
      items: [{ price: 1000, by: ["Ann", "Bob"] }, { price: 400 }],
      fees: [{ amount: 140 }, discount(70)],
    });
    expect(totals).toMatchObject({
      unclaimedTotal: 400,
      unclaimedItems: [{ itemName: "Item", price: 400 }],
      groupSubtotal: 1000,
      totalTax: 140,
      totalDiscount: 70,
      tipValue: 0,
      fees: [{ label: "Row", amount: 140 }],
    });
    expect(totals.participants[0]).toMatchObject({
      name: "Ann",
      isHost: true,
      subtotal: 500,
      tax: 50,
      discount: 25,
      tip: 0,
      total: 525,
      claimedItems: [{ itemName: "Item", sharePrice: 500, claimCount: 2 }],
    });
  });
});

describe("the whole bill", () => {
  it("includes unclaimed items, and their part of everything else", async () => {
    const totals = await totalsFor({
      items: [{ price: 3000, by: ["Ann"] }, { price: 1000 }],
      fees: [{ amount: 400 }, discount(800)],
      session: { tipType: "percent_total", tipValue: 10 },
    });
    expect(totals.wholeBill).toBe(4000 + 400 - 800 + 440);
    expect(totals.claimedSoFar).toBe(3000 + 300 - 600 + 330);
    // Bob and Cy claimed nothing
    expect(totals.participants.map((p) => p.total)).toEqual([3030, 0, 0]);
  });

  it("counts an item's quantity in the shares too", async () => {
    const totals = await totalsFor({
      items: [
        { price: 501, quantity: 2, by: all },
        { price: 300, quantity: 2 },
      ],
    });
    expect(totals.participants.map((p) => p.total)).toEqual([334, 334, 334]);
    expect(totals.unclaimedTotal).toBe(600);
    expect(totals.wholeBill).toBe(1602);
  });

  it("counts an old bill's tax and gratuity as fees", async () => {
    const totals = await totalsFor({
      items: [{ price: 4000, by: ["Ann"] }],
      fees: [discount(1000)],
      session: {
        tax: 320,
        gratuity: 600,
        tipType: "percent_total",
        tipValue: 10,
      },
    });
    expect(totals.fees).toEqual([
      { label: "Tax", amount: 320 },
      { label: "Gratuity", amount: 600 },
    ]);
    expect(totals.wholeBill).toBe(4000 - 1000 + 920 + 492);
    expect(totals.participants[0].total).toBe(totals.wholeBill);
  });

  it("drops the old tax, not the gratuity, once there are fee rows", async () => {
    const totals = await totalsFor({
      items: [{ price: 4000, by: ["Ann"] }],
      fees: [{ amount: 250 }],
      session: { tax: 320, gratuity: 600 },
    });
    expect(totals.taxTip.fees).toBe(850);
  });

  it("splits fees and a dollar tip by claims when every item is free", async () => {
    const totals = await totalsFor({
      items: [{ price: 0, by: ["Ann", "Bob"] }, { price: 0 }],
      fees: [{ amount: 400 }],
      session: { tipType: "manual", tipValue: 200 },
    });
    expect(totals.wholeBill).toBe(600);
    expect(totals.participants.map((p) => p.total)).toEqual([150, 150, 0]);
  });

  it("charges nobody while there are no items", async () => {
    const totals = await totalsFor({
      fees: [{ amount: 400 }],
      session: { tipType: "percent_total", tipValue: 20 },
    });
    expect(totals.itemCount).toBe(0);
    expect(totals.participants.map((p) => p.total)).toEqual([0, 0, 0]);
  });

  it("is the shares plus the unclaimed part, to the cent", () => {
    const fees = [277, 100];
    const parts = [
      { subtotal: 334, itemCount: 1 / 3 },
      { subtotal: 1152, itemCount: 5 / 6 },
      { subtotal: 0, itemCount: 0 },
      { subtotal: 2002, itemCount: 1 },
    ];
    for (const [tipType, tipValue] of [
      ["percent_total", 20],
      ["percent_subtotal", 20],
      ["manual", 1000],
    ] as const) {
      const bill = calculateBill({
        items: parts.map((p) => ({ price: p.subtotal, quantity: 1 })),
        fees: [...fees.map((amount) => ({ amount })), discount(501)],
        tipType,
        tipValue,
      });
      const shares = splitBill(bill, fees, tipType, parts);
      expect(sum(shares.map((s) => s.total))).toBe(bill.total);
      expect(shares[2].total).toBe(0);
    }
  });

  it("is what the shares add up to, for many different bills", async () => {
    // A fixed sequence, so a failure can be reproduced
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let i = 0; i < 150; i++) {
      const people = Array.from({ length: 1 + random(7) }, (_, n) => `P${n}`);
      const allClaimed = i % 2 === 0;
      const totals = await totalsFor({
        people,
        items: Array.from({ length: 1 + random(8) }, () => {
          const by = people.filter(() => random(2) === 0);
          return {
            price: random(5) === 0 ? 0 : random(5000),
            quantity: 1 + random(2),
            by: allClaimed && by.length === 0 ? [people[0]] : by,
          };
        }),
        fees: Array.from({ length: random(4) }, () => ({
          amount: random(1500),
          kind: random(3) === 0 ? "discount" : "fee",
        })),
        session: [
          {},
          { tipType: "percent_subtotal", tipValue: 17.5 },
          { tipType: "percent_total", tipValue: 33 },
          { tipType: "manual", tipValue: random(3000) },
        ][random(4)] as Tip,
      });
      const claimed = sum(totals.participants.map((p) => p.total));
      expect(claimed).toBe(totals.claimedSoFar);
      if (totals.unclaimedItems.length === 0) {
        expect(claimed).toBe(totals.wholeBill);
      } else {
        expect(claimed).toBeLessThanOrEqual(totals.wholeBill);
      }
      for (const p of totals.participants) {
        expect(p.total).toBe(p.subtotal - p.discount + p.tax + p.tip);
        expect(p.discount).toBeLessThanOrEqual(p.subtotal);
        if (p.claimedItems.length === 0) expect(p.total).toBe(0);
      }
    }
  });
});

describe("who is on the bill", () => {
  it("names the other sharers in join order, host first", async () => {
    const totals = await totalsFor({
      people: ["Dana", "Priya", "Theo", "Jules"],
      notJoined: ["Jules"],
      items: [
        { price: 1000, by: ["Theo", "Dana"] },
        { price: 1000, by: ["Jules", "Theo", "Priya", "Dana"] },
        { price: 1000, by: ["Priya"] },
      ],
    });
    const sharedWith = Object.fromEntries(
      totals.participants.map((p) => [
        p.name,
        p.claimedItems.map((item) => item.sharedWith),
      ]),
    );
    expect(sharedWith).toEqual({
      Dana: [["Theo"], ["Priya", "Theo", "Jules"]],
      Priya: [["Dana", "Theo", "Jules"], []],
      Theo: [["Dana"], ["Dana", "Priya", "Jules"]],
      Jules: [["Dana", "Priya", "Theo"]],
    });
    expect(totals.participants.map((p) => p.notJoined)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
});

describe("getTotals: who claimed an item for someone", () => {
  it("names the maker by their current name, and changes no amounts", async () => {
    const t = convexTest(schema);
    const { sessionId, hostParticipantId } = await t.mutation(
      api.sessions.create,
      { hostName: "Dana" },
    );
    const join = (name: string) =>
      t.mutation(api.participants.join, { sessionId, name });
    const mayaId = await join("Maya");
    const goneId = await join("Gone");
    const add = (name: string) =>
      t.mutation(api.items.add, {
        sessionId,
        participantId: hostParticipantId,
        name,
        price: 1001,
      });
    const [salad, soup, fries, tea] = [
      await add("Salad"),
      await add("Soup"),
      await add("Fries"),
      await add("Tea"),
    ];
    const seed = (
      itemId: typeof salad,
      participantId: typeof mayaId,
      claimedBy?: typeof mayaId,
    ) =>
      t.run((ctx) =>
        ctx.db.insert("claims", {
          sessionId,
          itemId,
          participantId,
          claimedBy,
        }),
      );
    await seed(salad, mayaId, hostParticipantId);
    await seed(salad, hostParticipantId);
    await seed(soup, mayaId);
    await seed(fries, mayaId, goneId);
    // The host took over a spot they had claimed this for
    await seed(tea, hostParticipantId, hostParticipantId);
    await t.mutation(api.participants.remove, {
      participantId: goneId,
      hostParticipantId,
    });
    await t.mutation(api.participants.updateName, {
      participantId: hostParticipantId,
      name: "Dana B",
      callerParticipantId: hostParticipantId,
    });

    const totals = await t.query(api.participants.getTotals, { sessionId });
    expect(
      totals.participants.map((p) => [
        p.name,
        p.subtotal,
        p.claimedItems.map((i) => [i.itemName, i.sharedWith, i.claimedBy]),
      ]),
    ).toEqual([
      [
        "Dana B",
        1501,
        [
          ["Salad", ["Maya"], undefined],
          ["Tea", [], undefined],
        ],
      ],
      [
        "Maya",
        2503,
        [
          ["Salad", ["Dana B"], "Dana B"],
          ["Soup", [], undefined],
          ["Fries", [], undefined],
        ],
      ],
    ]);
  });
});
