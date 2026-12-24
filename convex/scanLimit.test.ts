import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  BILL_DAILY_LIMIT,
  DEFAULT_DAILY_LIMIT,
  parseDailyLimit,
  scanDayStart,
} from "./scanLimit";

// Stands in for the Claude API, so tests can check whether it was called.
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
  storageId: Id<"_storage">;
};

const RECEIPT = {
  merchant: "Cafe",
  items: [{ name: "Tea", price: 3, quantity: 1 }],
  subtotal: 3,
  fees: [],
  discounts: [],
  total: 3,
  handwritten_tip: null,
};

function savePhoto(
  t: T,
  type = "image/png",
  size = 4,
): Promise<Id<"_storage">> {
  return t.run((ctx) =>
    ctx.storage.store(new Blob([new Uint8Array(size)], { type })),
  );
}

/** Uploads a photo to the bill with a pass, as after a passed check. */
async function uploadPhoto(
  t: T,
  host: { sessionId: Id<"sessions">; participantId: Id<"participants"> },
  type?: string,
  size?: number,
): Promise<Id<"_storage">> {
  const { passId } = await t.mutation(internal.receipts.issuePass, host);
  const storageId = await savePhoto(t, type, size);
  await t.mutation(api.receipts.saveReceiptImage, {
    ...host,
    storageId,
    passId,
  });
  return storageId;
}

/** A bill with a receipt photo saved by its host. */
async function newBill(t: T, type?: string, size?: number): Promise<Bill> {
  const { sessionId, hostParticipantId } = await t.mutation(
    api.sessions.create,
    { hostName: "Host" },
  );
  const host = { sessionId, participantId: hostParticipantId };
  return { ...host, storageId: await uploadPhoto(t, host, type, size) };
}

function scan(t: T, bill: Bill) {
  return t.action(api.actions.parseReceipt.parseReceipt, bill);
}

/** Takes a new photo for the bill and scans it. */
async function rescan(t: T, { sessionId, participantId }: Bill) {
  const host = { sessionId, participantId };
  return scan(t, { ...host, storageId: await uploadPhoto(t, host) });
}

/** Scans once on each of `n` new bills, so no bill reaches its own limit. */
async function scanNewBills(t: T, n: number) {
  const results = [];
  for (let i = 0; i < n; i++) results.push(await scan(t, await newBill(t)));
  return results;
}

async function counts(t: T) {
  const rows = await t.run((ctx) => ctx.db.query("scanCounts").collect());
  return {
    rows,
    app: rows.find((r) => r.sessionId === undefined)?.count ?? 0,
    bill: (id: Id<"sessions">) =>
      rows.find((r) => r.sessionId === id)?.count ?? 0,
  };
}

async function alertTitles(t: T): Promise<string[]> {
  const fns = await t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect(),
  );
  return fns
    .filter((f) => f.name.startsWith("alerts"))
    .map((f) => f.args[0].title);
}

const HALF = "Receipt scans at half of today's limit";
const LIMIT = "Receipt scans reached today's limit";
const DAILY = { error: "scan_limit", rejection_reason: "daily_limit" };
const BILL = { error: "scan_limit", rejection_reason: "bill_limit" };

function setLimit(limit: number | string) {
  vi.stubEnv("SCAN_DAILY_LIMIT", String(limit));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
  vi.stubEnv("SCAN_DAILY_LIMIT", undefined);
  claude.create.mockReset().mockResolvedValue({
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text: JSON.stringify({
          is_receipt: true,
          confidence: 0.99,
          data: RECEIPT,
        }),
      },
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("daily scan limit", () => {
  it("scans and counts while under the limit", async () => {
    const t = convexTest(schema);
    setLimit(5);
    const bill = await newBill(t);
    expect(await scan(t, bill)).toEqual(RECEIPT);
    expect(claude.create).toHaveBeenCalledTimes(1);
    const { app, bill: billCount } = await counts(t);
    expect(app).toBe(1);
    expect(billCount(bill.sessionId)).toBe(1);
  });

  it("allows the scan that reaches the limit and stops the next one", async () => {
    const t = convexTest(schema);
    setLimit(3);
    expect(await scanNewBills(t, 3)).toEqual([RECEIPT, RECEIPT, RECEIPT]);
    expect(claude.create).toHaveBeenCalledTimes(3);

    expect(await scan(t, await newBill(t))).toMatchObject(DAILY);
    expect(claude.create).toHaveBeenCalledTimes(3);
    expect((await counts(t)).app).toBe(3);
  });

  it("uses the default limit when none is set", async () => {
    const t = convexTest(schema);
    await t.run((ctx) =>
      ctx.db.insert("scanCounts", {
        dayStart: scanDayStart(Date.now()),
        count: DEFAULT_DAILY_LIMIT - 1,
        halfAlertSent: true,
      }),
    );
    const bill = await newBill(t);
    expect(await scan(t, bill)).toEqual(RECEIPT);
    expect(await rescan(t, bill)).toMatchObject(DAILY);
  });

  it("records no error and still lets people add items by hand", async () => {
    const t = convexTest(schema);
    setLimit(1);
    const bill = await newBill(t);
    await scan(t, bill);
    expect(await rescan(t, bill)).toMatchObject(DAILY);

    await t.mutation(api.items.add, {
      sessionId: bill.sessionId,
      participantId: bill.participantId,
      name: "Soup",
      price: 700,
    });
    const items = await t.query(api.items.listBySession, {
      sessionId: bill.sessionId,
    });
    expect(items.map((i) => i.name)).toEqual(["Soup"]);
    expect(await t.run((ctx) => ctx.db.query("errorGroups").collect())).toEqual(
      [],
    );
    expect(await alertTitles(t)).toEqual([LIMIT]);
  });

  it("starts over at 10:00 UTC", async () => {
    const t = convexTest(schema);
    setLimit(1);
    const bill = await newBill(t);
    await scan(t, bill);

    vi.setSystemTime(new Date("2026-12-16T09:59:59.999Z"));
    expect(await rescan(t, bill)).toMatchObject(DAILY);

    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    expect(await rescan(t, bill)).toEqual(RECEIPT);
    const { rows, app, bill: billCount } = await counts(t);
    expect(rows).toHaveLength(2); // Reset in place
    expect(app).toBe(1);
    expect(billCount(bill.sessionId)).toBe(1);
  });

  it("holds when several scans start at once near the limit", async () => {
    const t = convexTest(schema);
    setLimit(5);
    await scanNewBills(t, 3);
    const bills = [];
    for (let i = 0; i < 6; i++) bills.push(await newBill(t));

    const results = await Promise.all(bills.map((bill) => scan(t, bill)));
    expect(results.filter((r) => "items" in r)).toHaveLength(2);
    expect(results.filter((r) => "error" in r)).toHaveLength(4);
    expect(claude.create).toHaveBeenCalledTimes(5);
    expect((await counts(t)).app).toBe(5);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);
  });
});

describe("scan limit per bill", () => {
  it("stops one bill without using up the app's scans", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    for (let i = 0; i < BILL_DAILY_LIMIT; i++) {
      expect(await rescan(t, bill)).toEqual(RECEIPT);
    }
    expect(await rescan(t, bill)).toMatchObject(BILL);
    expect(claude.create).toHaveBeenCalledTimes(BILL_DAILY_LIMIT);
    expect((await counts(t)).app).toBe(BILL_DAILY_LIMIT);

    expect(await scan(t, await newBill(t))).toEqual(RECEIPT);

    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    expect(await rescan(t, bill)).toEqual(RECEIPT);
  });
});

describe("what counts as a scan", () => {
  it("counts scans that fail", async () => {
    const t = convexTest(schema);
    vi.spyOn(console, "error").mockImplementation(() => {});
    setLimit(1);
    claude.create.mockRejectedValue(new Error("API unavailable"));
    const bill = await newBill(t);
    await expect(scan(t, bill)).rejects.toThrow();
    expect((await counts(t)).app).toBe(1);

    expect(await rescan(t, bill)).toMatchObject(DAILY);
    expect(claude.create).toHaveBeenCalledTimes(1);
  });

  it("doesn't scan when counting fails", async () => {
    const t = convexTest(schema);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bill = await newBill(t);
    await t.run(async (ctx) => {
      const row = { dayStart: scanDayStart(Date.now()), count: 0 };
      await ctx.db.insert("scanCounts", row);
      await ctx.db.insert("scanCounts", row);
    });
    await expect(scan(t, bill)).rejects.toThrow();
    expect(claude.create).not.toHaveBeenCalled();
  });

  it("doesn't count photos that can't be scanned", async () => {
    const t = convexTest(schema);
    expect(await scan(t, await newBill(t, "image/heic"))).toMatchObject({
      rejection_reason: "unsupported_format",
    });
    expect(
      await scan(t, await newBill(t, "image/png", 5 * 1024 * 1024 + 1)),
    ).toMatchObject({ rejection_reason: "too_large" });
    expect((await counts(t)).rows).toEqual([]);
    expect(claude.create).not.toHaveBeenCalled();
  });
});

describe("who can scan", () => {
  async function expectRejected(promise: Promise<unknown>, message: string) {
    const error = await promise.then(
      () => null,
      (e) => e,
    );
    expect(error).toBeInstanceOf(ConvexError);
    // toContain: convex-test adds quotes to errors from an action's mutation
    expect(error.data).toContain(message);
  }

  it("scans only the photo saved on the bill", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    const other = await newBill(t);
    await expectRejected(
      scan(t, { ...bill, storageId: other.storageId }),
      "Receipt image not found for this session",
    );
    expect(claude.create).not.toHaveBeenCalled();
    expect((await counts(t)).rows).toEqual([]);
  });

  it("only the bill's host can scan or save a photo", async () => {
    const t = convexTest(schema);
    const bill = await newBill(t);
    const guestId = await t.mutation(api.participants.join, {
      sessionId: bill.sessionId,
      name: "Sam",
    });
    const otherHostId = (await newBill(t)).participantId;
    const { passId } = await t.mutation(internal.receipts.issuePass, {
      sessionId: bill.sessionId,
      participantId: bill.participantId,
    });
    const newPhoto = await savePhoto(t);

    const cases = [
      [guestId, "Only the host can"],
      [otherHostId, "Participant not in this session"],
    ] as const;
    for (const [participantId, message] of cases) {
      const caller = { ...bill, participantId };
      await expectRejected(
        scan(t, caller),
        message.replace(/can$/, "can scan the receipt"),
      );
      await expectRejected(
        t.mutation(api.receipts.saveReceiptImage, {
          ...caller,
          storageId: newPhoto,
          passId,
        }),
        message.replace(/can$/, "can add a receipt photo"),
      );
    }
    expect(claude.create).not.toHaveBeenCalled();
    expect((await counts(t)).rows).toEqual([]);
    const session = await t.query(api.sessions.get, { id: bill.sessionId });
    expect(session?.receiptImageId).toBe(bill.storageId);
  });
});

describe("phone alerts", () => {
  it("sends one at half the limit and one at the limit, each day", async () => {
    const t = convexTest(schema);
    setLimit(5); // Half rounds up to 3
    await scanNewBills(t, 2);
    expect(await alertTitles(t)).toEqual([]);
    await scanNewBills(t, 1);
    expect(await alertTitles(t)).toEqual([HALF]);
    await scanNewBills(t, 1);
    expect(await alertTitles(t)).toEqual([HALF]);
    await scanNewBills(t, 1);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);
    await scanNewBills(t, 3);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);

    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    await scanNewBills(t, 6);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT, HALF, LIMIT]);
  });

  it("doesn't repeat when the limit is raised during the day", async () => {
    const t = convexTest(schema);
    setLimit(2);
    await scanNewBills(t, 3);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);
    setLimit(4);
    expect(await scanNewBills(t, 3)).toMatchObject([RECEIPT, RECEIPT, DAILY]);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);
  });

  it("doesn't skip when the limit is lowered during the day", async () => {
    const t = convexTest(schema);
    setLimit(20);
    await scanNewBills(t, 4);
    expect(await alertTitles(t)).toEqual([]);
    setLimit(6); // Already past half of this
    await scanNewBills(t, 1);
    expect(await alertTitles(t)).toEqual([HALF]);
    setLimit(3); // Already past this
    expect(await scanNewBills(t, 2)).toMatchObject([DAILY, DAILY]);
    expect(await alertTitles(t)).toEqual([HALF, LIMIT]);
  });

  it("sends only the limit alert when both are due at once", async () => {
    const t = convexTest(schema);
    setLimit(1);
    await scanNewBills(t, 3);
    expect(await alertTitles(t)).toEqual([LIMIT]);
  });

  it("alerts once a day when the limit is 0", async () => {
    const t = convexTest(schema);
    setLimit(0);
    expect(await scanNewBills(t, 2)).toMatchObject([DAILY, DAILY]);
    expect(await alertTitles(t)).toEqual([LIMIT]);
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    await scanNewBills(t, 2);
    expect(await alertTitles(t)).toEqual([LIMIT, LIMIT]);
    expect(claude.create).not.toHaveBeenCalled();
    const { rows } = await counts(t);
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(0);
  });
});

describe("helpers", () => {
  it("scan days start at 10:00 UTC", () => {
    const at = (iso: string) => scanDayStart(Date.parse(iso));
    const day = Date.parse("2026-07-04T10:00:00Z");
    expect(at("2026-07-04T10:00:00Z")).toBe(day);
    expect(at("2026-07-05T09:59:59.999Z")).toBe(day);
    // Midnight UTC, dinnertime in the US, is the same scan day
    expect(at("2026-07-05T00:00:00Z")).toBe(day);
    expect(at("2026-07-04T09:59:59.999Z")).toBe(day - 24 * 60 * 60 * 1000);
  });

  it("reads SCAN_DAILY_LIMIT, falling back to the default", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseDailyLimit("10")).toBe(10);
    expect(parseDailyLimit(" 250 \n")).toBe(250);
    expect(parseDailyLimit("0")).toBe(0);
    expect(parseDailyLimit(undefined)).toBe(DEFAULT_DAILY_LIMIT);
    expect(parseDailyLimit("  ")).toBe(DEFAULT_DAILY_LIMIT);
    expect(warn).not.toHaveBeenCalled();

    const invalid = ["ten", "-5", "1.5", "1e3", "Infinity", "9".repeat(400)];
    for (const value of invalid) {
      expect(parseDailyLimit(value)).toBe(DEFAULT_DAILY_LIMIT);
    }
    expect(warn).toHaveBeenCalledTimes(invalid.length);
  });
});
