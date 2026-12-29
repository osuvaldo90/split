import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  E2E_TRAILER_MARK,
  E2E_RECEIPT_FIXTURE_SHA256,
  shouldMockReceiptScan,
} from "./e2eReceipt";
import { BACKSTOP_MS, READING_DEADLINE_MS } from "./receiptScans";
import { BILL_DAILY_LIMIT, scanDayStart } from "./scanLimit";
import { readFileSync } from "node:fs";

// Stands in for the Claude API.
const claude = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: claude.create };
  },
}));

type T = ReturnType<typeof convexTest>;
type Bill = {
  sessionId: Id<"sessions">;
  participantId: Id<"participants">;
};

const RECEIPT = {
  merchant: "Cafe",
  items: [
    { name: "Tea", price: 3, quantity: 1 },
    { name: "Cake", price: 5.5, quantity: 1 },
  ],
  subtotal: 8.5,
  fees: [{ label: "Tax", amount: 0.8 }],
  discounts: [{ label: "Coupon", amount: 1 }],
  total: 8.3,
  handwritten_tip: { detected: true, amount: 2.5, confidence: 0.9 },
};

const reply = (data: object) => ({
  stop_reason: "end_turn",
  content: [
    {
      type: "text",
      text: JSON.stringify({ is_receipt: true, confidence: 0.99, data }),
    },
  ],
});

/** Claude's next answer, held back until released. */
function holdClaude() {
  let answer!: (response: unknown) => void;
  let fail!: (error: Error) => void;
  claude.create.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      }),
  );
  return {
    answer: (data: object) => answer(reply(data)),
    fail: (message: string) => fail(new Error(message)),
  };
}

function savePhoto(t: T, type = "image/png"): Promise<Id<"_storage">> {
  return t.run((ctx) =>
    ctx.storage.store(new Blob([new Uint8Array(4)], { type })),
  );
}

async function newBill(t: T): Promise<Bill> {
  const { sessionId, hostParticipantId } = await t.mutation(
    api.sessions.create,
    { hostName: "Host" },
  );
  return { sessionId, participantId: hostParticipantId };
}

function claim(t: T, bill: Bill, itemId: Id<"items">) {
  return t.mutation(api.claims.claim, {
    ...bill,
    itemId,
    callerParticipantId: bill.participantId,
  });
}

/** A bill with something in every part that a scan can replace. */
async function newFullBill(t: T): Promise<Bill> {
  const bill = await newBill(t);
  const itemId = await t.mutation(api.items.add, {
    ...bill,
    name: "Soup",
    price: 700,
  });
  await claim(t, bill, itemId);
  await t.mutation(api.fees.add, { ...bill, label: "Old fee", amount: 100 });
  await t.mutation(api.sessions.updateMerchant, { ...bill, merchant: "Diner" });
  await t.mutation(api.sessions.updateTip, {
    ...bill,
    tipType: "percent_total",
    tipValue: 18,
  });
  return bill;
}

/** Everything a scan can change, with IDs. */
async function contents(t: T, { sessionId }: Bill) {
  const session = await t.query(api.sessions.get, { id: sessionId });
  return {
    items: await t.query(api.items.listBySession, { sessionId }),
    claims: await t.query(api.claims.listBySession, { sessionId }),
    fees: await t.query(api.fees.listBySession, { sessionId }),
    merchant: session?.merchant,
    tip: [session?.tipType, session?.tipValue],
  };
}

const names = async (t: T, bill: Bill) =>
  (await contents(t, bill)).items.map((item) => item.name);

async function start(t: T, bill: Bill, type?: string) {
  const storageId = await savePhoto(t, type);
  await t.mutation(api.receiptScans.start, { ...bill, storageId });
}

const current = (t: T, bill: Bill) => t.query(api.receiptScans.current, bill);

/** Runs what is due now, but not the backstop. */
const settle = (t: T) =>
  t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0));

/** Starts what is due, up to where Claude is reading `calls` photos in all. */
async function untilReading(calls: number) {
  vi.advanceTimersByTime(0);
  await vi.waitFor(() => expect(claude.create).toHaveBeenCalledTimes(calls));
}

async function errors(t: T) {
  return await t.run(async (ctx) => ({
    groups: await ctx.db.query("errorGroups").collect(),
    budgets: (await ctx.db.query("errorBudgets").collect()).map(
      (b) => b.budget,
    ),
  }));
}

async function scanCount(t: T, bill: Bill) {
  const rows = await t.run((ctx) => ctx.db.query("scanCounts").collect());
  return rows.find((row) => row.sessionId === bill.sessionId)?.count ?? 0;
}

/** The error data, which convex-test sometimes leaves as JSON. */
async function errorData(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error).not.toBeNull();
  try {
    return JSON.parse(error.data);
  } catch {
    return error.data;
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "Date"],
  });
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  vi.stubEnv("SCAN_DAILY_LIMIT", undefined);
  claude.create.mockReset().mockResolvedValue(reply(RECEIPT));
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a scan saves what it finds", () => {
  it("saves items, fees, merchant and tip without the page's help", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const storageId = await savePhoto(t);
    await t.mutation(api.receiptScans.start, { ...bill, storageId });
    expect(await current(t, bill)).toMatchObject({ status: "running" });
    await settle(t);

    const { items, claims, fees, merchant, tip } = await contents(t, bill);
    expect(items.map((i) => [i.name, i.price])).toEqual([
      ["Tea", 300],
      ["Cake", 550],
    ]);
    expect(claims).toEqual([]);
    expect(fees.map((f) => [f.label, f.amount, f.kind])).toEqual([
      ["Tax", 80, "fee"],
      ["Coupon", 100, "discount"],
    ]);
    expect(merchant).toBe("Cafe");
    expect(tip).toEqual(["manual", 250]);
    expect(await current(t, bill)).toMatchObject({ status: "done" });
    const session = await t.query(api.sessions.get, { id: bill.sessionId });
    expect(session?.receiptImageId).toBe(storageId);
    expect(await scanCount(t, bill)).toBe(1);
  });

  it("leaves what the receipt doesn't say as it is", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const before = await contents(t, bill);
    for (const tip of [
      null,
      { detected: false, amount: 5, confidence: 0.9 },
      { detected: true, amount: null, confidence: 0.9, raw_text: "CASH" },
      { detected: true, confidence: 0.9 },
      { detected: true, amount: 5, confidence: 0.79 },
    ]) {
      claude.create.mockResolvedValueOnce(
        reply({
          ...RECEIPT,
          merchant: null,
          fees: [],
          discounts: [],
          handwritten_tip: tip,
        }),
      );
      await start(t, bill);
      await settle(t);
      const after = await contents(t, bill);
      expect(after.items).toHaveLength(2);
      expect(after.fees).toEqual(before.fees);
      expect(after.merchant).toBe("Diner");
      expect(after.tip).toEqual(["percent_total", 18]);
    }
  });

  it("replaces the items with none when the receipt has none", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    claude.create.mockResolvedValue(reply({ ...RECEIPT, items: [] }));
    await start(t, bill);
    await settle(t);
    expect(await names(t, bill)).toEqual([]);
    expect(await current(t, bill)).toMatchObject({ status: "done" });
  });

  it("saves nothing if any part can't be saved, and says why", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const before = await contents(t, bill);
    const item = RECEIPT.items[0];
    const fee = RECEIPT.fees[0];
    const cases = [
      [
        { fees: [fee, { label: "Tax", amount: 200_000 }] },
        "Fee amount cannot exceed $100,000",
      ],
      [{ fees: [{ label: " ", amount: 1 }] }, "Fee label cannot be empty"],
      [{ fees: Array(51).fill(fee) }, "Too many fees (max 50)"],
      [
        { discounts: [{ label: "Coupon", amount: 200_000 }] },
        "Discount amount cannot exceed $100,000",
      ],
      [
        { items: [item, { ...item, price: 200_000 }] },
        "Price cannot exceed $100,000",
      ],
      [
        { items: [item, { ...item, name: "x".repeat(201) }] },
        "Item name cannot exceed 200 characters",
      ],
      [{ items: [{ ...item, quantity: 0.5 }] }, "Quantity must be at least 1"],
      [{ items: Array(501).fill(item) }, "Too many items (max 500)"],
      [
        {
          handwritten_tip: { detected: true, amount: 200_000, confidence: 0.9 },
        },
        "Tip amount cannot exceed $100,000",
      ],
    ] as const;
    for (const [part, message] of cases) {
      claude.create.mockResolvedValueOnce(reply({ ...RECEIPT, ...part }));
      await start(t, bill);
      await settle(t);
      expect(await current(t, bill)).toMatchObject({
        status: "failed",
        failure: { kind: "refused", message },
      });
      expect(await contents(t, bill)).toEqual(before);
      // Don't run into the limit per bill
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query("scanCounts").collect()) {
          await ctx.db.delete(row._id);
        }
      });
    }
    expect((await errors(t)).groups).toEqual([]);
  });

  it("saves once", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await start(t, bill);
    await settle(t);
    const { scanId } = (await current(t, bill))!;
    const [item] = (await contents(t, bill)).items;
    await claim(t, bill, item._id);
    const before = await contents(t, bill);

    expect(
      await t.mutation(internal.receiptScans.save, {
        scanId,
        items: [{ name: "Again", price: 1, quantity: 1 }],
        fees: [{ label: "Again", amount: 1, kind: "fee" }],
        merchant: "Again",
        tip: 1,
      }),
    ).toEqual({ status: "dropped" });
    expect(
      await t.mutation(internal.receiptScans.fail, {
        scanId,
        failure: { kind: "unexpected" },
      }),
    ).toBe("over");
    expect(await contents(t, bill)).toEqual(before);
    expect(await current(t, bill)).toMatchObject({ status: "done" });
  });

  it("refuses the host's late claim for someone on a replaced item", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const oldItem = (await contents(t, bill)).items[0];
    const forMaya = {
      participantId: await t.mutation(api.participants.join, {
        sessionId: bill.sessionId,
        name: "Maya",
      }),
      callerParticipantId: bill.participantId,
      itemId: oldItem._id,
    };
    await start(t, bill);
    await settle(t);
    expect(await names(t, bill)).toEqual(["Tea", "Cake"]);

    // A string is a deliberate refusal, which doesn't alert
    expect(
      await errorData(
        t.mutation(api.claims.claim, { sessionId: bill.sessionId, ...forMaya }),
      ),
    ).toBe("Item not found");
    await t.mutation(api.claims.unclaim, forMaya);
    expect((await contents(t, bill)).claims).toEqual([]);
  });

  it("keeps one row per bill, however many scans", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    const other = await newBill(t);
    await start(t, other);
    for (let i = 0; i < 4; i++) {
      await start(t, bill);
      if (i % 2) await settle(t);
    }
    const rows = await t.run((ctx) => ctx.db.query("receiptScans").collect());
    expect(rows.map((r) => r.sessionId).sort()).toEqual(
      [bill.sessionId, other.sessionId].sort(),
    );
  });
});

describe("a newer scan replaces an older one", () => {
  const OLDER = { ...RECEIPT, merchant: "Older", items: [RECEIPT.items[0]] };
  const NEWER = {
    ...RECEIPT,
    merchant: "Newer",
    items: [{ name: "Wine", price: 9, quantity: 1 }],
  };

  async function startTwo(t: T) {
    const bill = await newBill(t);
    const older = holdClaude();
    await start(t, bill);
    await untilReading(1);
    const newer = holdClaude();
    await start(t, bill);
    await untilReading(2);
    const waitFor = (status: string) =>
      vi.waitFor(async () =>
        expect(await current(t, bill)).toMatchObject({ status }),
      );
    return { bill, older, newer, waitFor };
  }

  it("drops an older result that comes after the newer one", async () => {
    const t = convexTest(schema);
    const { bill, older, newer, waitFor } = await startTwo(t);
    newer.answer(NEWER);
    await waitFor("done");
    const before = await contents(t, bill);
    expect(before.merchant).toBe("Newer");
    older.answer(OLDER);
    await t.finishInProgressScheduledFunctions();
    expect(await contents(t, bill)).toEqual(before);
    expect(await scanCount(t, bill)).toBe(2);
  });

  it("drops an older result that comes before the newer one", async () => {
    const t = convexTest(schema);
    const { bill, older, newer, waitFor } = await startTwo(t);
    older.answer(OLDER);
    // Gives the older one time to finish
    for (let i = 0; i < 50; i++) await t.run(async () => null);
    expect(await names(t, bill)).toEqual([]);
    expect(await current(t, bill)).toMatchObject({ status: "running" });
    newer.answer(NEWER);
    await waitFor("done");
    await t.finishInProgressScheduledFunctions();
    expect(await names(t, bill)).toEqual(["Wine"]);
  });

  it("drops an older failure, but still records it", async () => {
    const t = convexTest(schema);
    const { bill, older, newer, waitFor } = await startTwo(t);
    older.fail("API unavailable");
    await vi.waitFor(async () =>
      expect((await errors(t)).groups).toHaveLength(1),
    );
    expect(await current(t, bill)).toMatchObject({ status: "running" });
    newer.answer(NEWER);
    await waitFor("done");
    await t.finishInProgressScheduledFunctions();
    expect(await names(t, bill)).toEqual(["Wine"]);
  });

  it("doesn't count or read a photo that was replaced before that", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await start(t, bill);
    await start(t, bill);
    await settle(t);
    expect(claude.create).toHaveBeenCalledTimes(1);
    expect(await scanCount(t, bill)).toBe(1);
    expect(await current(t, bill)).toMatchObject({ status: "done" });
  });

  it("isn't disturbed by an old page that only saves a photo", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await start(t, bill);
    await t.mutation(api.receipts.saveReceiptImage, {
      ...bill,
      storageId: await savePhoto(t),
    });
    await settle(t);
    expect(await names(t, bill)).toEqual(["Tea", "Cake"]);
  });
});

describe("a scan that fails", () => {
  it("tells the host why, and leaves the bill alone", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const before = await contents(t, bill);
    claude.create.mockResolvedValue({
      stop_reason: "end_turn",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            is_receipt: false,
            confidence: 0.9,
            rejection_reason: "blurry",
            description: "A blur",
          }),
        },
      ],
    });
    await start(t, bill);
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      status: "failed",
      failure: { kind: "rejected", reason: "blurry" },
      shownUntil: null,
    });
    expect(await scanCount(t, bill)).toBe(1);

    await start(t, bill, "image/heic");
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      failure: { kind: "rejected", reason: "unsupported_format" },
    });
    expect(await scanCount(t, bill)).toBe(1);
    expect(await contents(t, bill)).toEqual(before);
    expect((await errors(t)).groups).toEqual([]);
  });

  it("at a limit, says so until the scan day ends", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    for (let i = 0; i <= BILL_DAILY_LIMIT; i++) {
      await start(t, bill);
      await settle(t);
    }
    expect(await current(t, bill)).toMatchObject({
      status: "failed",
      failure: { kind: "limit", reason: "bill_limit" },
      shownUntil: Date.parse("2026-12-16T10:00:00Z"),
    });
    expect(claude.create).toHaveBeenCalledTimes(BILL_DAILY_LIMIT);
    expect(await scanCount(t, bill)).toBe(BILL_DAILY_LIMIT);
    expect((await errors(t)).groups).toEqual([]);
  });

  it("records an unexpected error once, in the public actions' budget", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    claude.create.mockRejectedValue(new Error("API unavailable"));
    await t.mutation(internal.errors.hourly, {}); // Sweeps from here on
    await start(t, bill);
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      status: "failed",
      failure: { kind: "unexpected" },
    });
    vi.setSystemTime(Date.now() + 1000);
    await t.mutation(internal.errors.hourly, {});
    const { groups, budgets } = await errors(t);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      functionName: "actions/parseReceipt",
      message: "API unavailable",
      count: 1,
    });
    expect(budgets).toEqual(["publicAction"]);
    const failedJobs = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (job) => job.state.kind === "failed",
      ),
    );
    expect(failedJobs).toEqual([]);
  });

  it("records a bug while saving, too", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await start(t, bill);
    // Makes the save throw after it has added the items
    claude.create.mockImplementationOnce(async () => {
      await t.run((ctx) => ctx.db.delete(bill.sessionId));
      return reply(RECEIPT);
    });
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      failure: { kind: "unexpected" },
    });
    const { groups, budgets } = await errors(t);
    expect(groups).toHaveLength(1);
    expect(budgets).toEqual(["publicAction"]);
    expect(await names(t, bill)).toEqual([]);
  });

  it("ends even if recording the error fails", async () => {
    const t = convexTest(schema);
    const breakRecording = () =>
      t.run(async (ctx) => {
        for (let i = 0; i < 2; i++) {
          await ctx.db.insert("errorBudgets", {
            budget: "publicAction",
            hourStart: Date.now(),
            alertsThisHour: 0,
            eventsThisHour: 0,
          });
        }
      });
    await breakRecording();
    const bill = await newBill(t);
    claude.create.mockRejectedValue(new Error("API unavailable"));
    await start(t, bill);
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      failure: { kind: "unexpected" },
    });

    holdClaude();
    await start(t, bill);
    const { scanId } = (await current(t, bill))!;
    await t.mutation(internal.receiptScans.backstop, { scanId });
    expect(await current(t, bill)).toMatchObject({
      scanId,
      failure: { kind: "unexpected" },
    });
  });

  it("a photo the model declines keeps its message and low-priority record", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    claude.create.mockResolvedValue({ stop_reason: "refusal", content: [] });
    await start(t, bill);
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      failure: {
        kind: "unreadable",
        error: "Receipt scan was declined by the model",
        raw: "",
      },
    });
    expect((await errors(t)).groups).toMatchObject([
      { priority: "low", count: 1 },
    ]);
  });
});

describe("a scan that never finishes", () => {
  it("gives up on Claude at the deadline", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    let signal: AbortSignal | undefined;
    claude.create.mockImplementationOnce((_, options) => {
      signal = options.signal;
      return new Promise(() => {});
    });
    await start(t, bill);
    await untilReading(1);
    // vi.waitFor in untilReading has moved the clock a little already
    vi.advanceTimersByTime(READING_DEADLINE_MS - 5000);
    expect(signal!.aborted).toBe(false);
    vi.advanceTimersByTime(5000);
    await t.finishInProgressScheduledFunctions();
    expect(signal!.aborted).toBe(true);
    expect(await current(t, bill)).toMatchObject({
      failure: { kind: "unexpected" },
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers); // And the backstop
    expect((await errors(t)).groups).toMatchObject([{ count: 1 }]);
  });

  it("is ended by the backstop when its action never runs", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    const before = await contents(t, bill);
    const storageId = await savePhoto(t);
    await t.mutation(api.receipts.saveReceiptImage, { ...bill, storageId });
    // Starts a scan without an action
    const scanId = await t.mutation(internal.receiptScans.startFromOldPage, {
      ...bill,
      storageId,
    });
    vi.advanceTimersByTime(BACKSTOP_MS - 1);
    expect(await current(t, bill)).toMatchObject({ status: "running" });
    vi.advanceTimersByTime(1);
    await settle(t);
    expect(await current(t, bill)).toMatchObject({
      scanId,
      failure: { kind: "unexpected" },
    });
    const { groups, budgets } = await errors(t);
    expect(groups).toMatchObject([
      { functionName: "actions/parseReceipt", count: 1 },
    ]);
    expect(budgets).toEqual(["publicAction"]);

    // A result that comes after it is dropped
    expect(
      await t.mutation(internal.receiptScans.save, {
        scanId,
        items: [],
        fees: [],
        merchant: null,
        tip: null,
      }),
    ).toEqual({ status: "dropped" });
    expect(await contents(t, bill)).toEqual(before);

    await start(t, bill);
    await settle(t);
    expect(await names(t, bill)).toEqual(["Tea", "Cake"]);
  });

  it("the backstop leaves finished and replaced scans alone", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await start(t, bill);
    await settle(t);
    const done = (await current(t, bill))!;
    await t.mutation(internal.receiptScans.backstop, { scanId: done.scanId });
    expect(await current(t, bill)).toEqual(done);

    holdClaude();
    await start(t, bill);
    await t.mutation(internal.receiptScans.backstop, { scanId: done.scanId });
    expect(await current(t, bill)).toMatchObject({ status: "running" });
    expect((await errors(t)).groups).toEqual([]);
  });
});

describe("who can scan", () => {
  it("refuses a guest and another bill's host, and does nothing", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    const guestId = await t.mutation(api.participants.join, {
      sessionId: bill.sessionId,
      name: "Sam",
    });
    const otherHostId = (await newBill(t)).participantId;
    const storageId = await savePhoto(t);
    const refusals = [
      [guestId, "Only the host can scan the receipt"],
      [otherHostId, "Participant not in this session"],
    ] as const;
    for (const [participantId, message] of refusals) {
      const args = { sessionId: bill.sessionId, participantId };
      expect(
        await errorData(
          t.mutation(api.receiptScans.start, { ...args, storageId }),
        ),
      ).toBe(message);
    }
    const rows = await t.run(async (ctx) => [
      ...(await ctx.db.query("receiptScans").collect()),
      ...(await ctx.db.query("scanCounts").collect()),
      ...(await ctx.db.system.query("_scheduled_functions").collect()),
    ]);
    expect(rows).toEqual([]);
    const session = await t.query(api.sessions.get, { id: bill.sessionId });
    expect(session?.receiptImageId).toBeUndefined();

    // Nor can they see the scan or close its message
    claude.create.mockRejectedValue(new Error("API unavailable"));
    await start(t, bill);
    await settle(t);
    const scan = (await current(t, bill))!;
    expect(JSON.stringify(scan)).not.toContain("storageId");
    for (const [participantId, message] of refusals) {
      const args = { sessionId: bill.sessionId, participantId };
      expect(await t.query(api.receiptScans.current, args)).toBeNull();
      expect(
        await errorData(
          t.mutation(api.receiptScans.dismiss, {
            ...args,
            scanId: scan.scanId,
          }),
        ),
      ).toBe(message);
    }
    expect(await current(t, bill)).toEqual(scan);
  });
});

describe("closing a message", () => {
  it("closes it for good, and never a newer scan's", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    claude.create.mockRejectedValue(new Error("API unavailable"));
    await start(t, bill);
    await settle(t);
    const { scanId } = (await current(t, bill))!;
    await t.mutation(api.receiptScans.dismiss, { ...bill, scanId });
    expect(await current(t, bill)).toEqual({ scanId, status: "dismissed" });

    await start(t, bill);
    await t.mutation(api.receiptScans.dismiss, { ...bill, scanId });
    await settle(t);
    await t.mutation(api.receiptScans.dismiss, { ...bill, scanId });
    expect(await current(t, bill)).toMatchObject({ status: "failed" });
  });
});

// Pages loaded before the server saved scans itself: they call parseReceipt and
// then save its reply, always with items:addBulk.
describe("pages still on the old code", () => {
  const EMPTY = {
    merchant: null,
    items: [],
    subtotal: null,
    fees: [],
    discounts: [],
    total: null,
    handwritten_tip: null,
  };

  async function oldScan(t: T, bill: Bill) {
    const args = { ...bill, storageId: await savePhoto(t) };
    await t.mutation(api.receipts.saveReceiptImage, args);
    return await t.action(api.actions.parseReceipt.parseReceipt, args);
  }

  it("a scan is saved by the server, and the page's own save changes nothing", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    expect(await oldScan(t, bill)).toEqual(EMPTY);
    const [tea] = (await contents(t, bill)).items;
    await claim(t, bill, tea._id);
    const before = await contents(t, bill);
    expect(before.items.map((i) => i.name)).toEqual(["Tea", "Cake"]);
    expect(before.claims).toHaveLength(1);

    const saves = [
      [],
      [
        { name: "Tea", price: 300, quantity: 1 },
        { name: "Cake", price: 550, quantity: 1 },
      ],
    ];
    for (const items of saves) {
      expect(await t.mutation(api.items.addBulk, { ...bill, items })).toEqual(
        [],
      );
    }
    await t.mutation(api.sessions.updateMerchant, {
      ...bill,
      merchant: "Cafe",
    });
    expect(
      await t.mutation(api.fees.addBulk, {
        ...bill,
        fees: [{ label: "Tax", amount: 80 }],
      }),
    ).toEqual([]);
    await t.mutation(api.sessions.updateTip, {
      ...bill,
      tipType: "manual",
      tipValue: 250,
    });
    expect(await contents(t, bill)).toEqual(before);
  });

  it("the page's own save is still checked", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    await oldScan(t, bill);
    const items = [{ name: "Tea", price: 20_000_000 }];
    expect(
      await errorData(t.mutation(api.items.addBulk, { ...bill, items })),
    ).toBe("Price cannot exceed $100,000");
    const guestId = await t.mutation(api.participants.join, {
      sessionId: bill.sessionId,
      name: "Sam",
    });
    const guest = { ...bill, participantId: guestId };
    expect(
      await errorData(t.mutation(api.items.addBulk, { ...guest, items: [] })),
    ).toBe("Only the host can replace all items");
    expect(
      await errorData(t.mutation(api.fees.addBulk, { ...guest, fees: [] })),
    ).toBe("Only the host can replace all fees");
  });

  it("the page saves a scan that the old backend was still running", async () => {
    const t = convexTest(schema);
    const bill = await newFullBill(t);
    await t.mutation(api.items.addBulk, {
      ...bill,
      items: [{ name: "Tea", price: 300 }],
    });
    await t.mutation(api.fees.addBulk, {
      ...bill,
      fees: [{ label: "Tax", amount: 80 }],
    });
    const { items, fees } = await contents(t, bill);
    expect(items.map((i) => i.name)).toEqual(["Tea"]);
    expect(fees.map((f) => f.label)).toEqual(["Tax"]);
  });

  it("failures reach the page as they did", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    claude.create.mockResolvedValueOnce(
      reply({ ...RECEIPT, fees: [{ label: "Tax", amount: 200_000 }] }),
    );
    expect(await errorData(oldScan(t, bill))).toBe(
      "Fee amount cannot exceed $100,000",
    );
    expect((await errors(t)).groups).toEqual([]);

    claude.create.mockRejectedValueOnce(new Error("API unavailable"));
    expect(await errorData(oldScan(t, bill))).toEqual({
      kind: "unexpected",
      message: "Internal error",
      reported: true,
    });
    expect((await errors(t)).groups).toMatchObject([{ count: 1 }]);
    expect(await current(t, bill)).toMatchObject({
      failure: { kind: "unexpected" },
    });
  });

  it("a result that was dropped is an empty reply", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    const older = holdClaude();
    const result = oldScan(t, bill);
    await vi.waitFor(() => expect(claude.create).toHaveBeenCalledTimes(1));
    claude.create.mockResolvedValue(
      reply({ ...RECEIPT, items: [{ name: "Wine", price: 9, quantity: 1 }] }),
    );
    await start(t, bill);
    vi.advanceTimersByTime(0);
    await vi.waitFor(async () =>
      expect(await names(t, bill)).toEqual(["Wine"]),
    );
    older.answer(RECEIPT);
    expect(await result).toEqual(EMPTY);
    expect(await names(t, bill)).toEqual(["Wine"]);
  });
});

describe("the E2E tests' mock", () => {
  const url = "http://127.0.0.1:40123/scan";

  async function startWithTrailer(t: T, bill: Bill) {
    const photo = Buffer.concat([
      readFileSync("e2e/fixtures/receipt.png"),
      Buffer.from(E2E_TRAILER_MARK + url),
    ]);
    const storageId = await t.run((ctx) =>
      ctx.storage.store(
        new Blob([new Uint8Array(photo)], { type: "image/png" }),
      ),
    );
    await t.mutation(api.receiptScans.start, { ...bill, storageId });
    await settle(t);
  }

  it("gets a scan's result from the photo's URL on a local backend", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    const fetchMock = vi.fn(async () => Response.json(RECEIPT));
    vi.stubGlobal("fetch", fetchMock);
    await startWithTrailer(t, bill);
    expect(fetchMock).toHaveBeenCalledWith(url, expect.anything());
    expect(claude.create).not.toHaveBeenCalled();
    expect(await names(t, bill)).toEqual(["Tea", "Cake"]);
  });

  it("never does on a cloud deployment", async () => {
    const cloud = "https://happy-otter-123.convex.cloud";
    expect(shouldMockReceiptScan(cloud, E2E_RECEIPT_FIXTURE_SHA256)).toBe(
      false,
    );
    const t = convexTest(schema);
    const bill = await newBill(t);
    vi.stubEnv("CONVEX_CLOUD_URL", cloud);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await startWithTrailer(t, bill);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(claude.create).toHaveBeenCalledTimes(1);
  });
});
