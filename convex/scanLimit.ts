// convex/scanLimit.ts
// Receipt scanning has a daily limit: one for the whole app and one per bill.
//
// parseReceipt calls `reserve` right before each scan. Checking the limits and
// counting the scan happen in one mutation, so scans that start at the same
// time are counted one after the other. A scan stays counted if it fails.

import { ConvexError, v } from "convex/values";
import { internalMutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { deploymentName, HOUR_MS } from "./errors";
import { UPLOAD_PASS_LIFETIME_MS } from "./receipts";

/** Scans per day for the whole app, unless SCAN_DAILY_LIMIT is set. */
export const DEFAULT_DAILY_LIMIT = 100;
/** Scans per day for one bill: enough for a few retakes. */
export const BILL_DAILY_LIMIT = 10;

const DAY_MS = 24 * HOUR_MS;
// Counts start over at 10:00 UTC, when it's night or early morning across the
// US (5am EST / 6am EDT, 2am PST / 3am PDT), so never in the middle of dinner.
const DAY_START_OFFSET_MS = 10 * HOUR_MS;

/** When the scan day that `now` falls in started (10:00 UTC). */
export function scanDayStart(now: number): number {
  return (
    Math.floor((now - DAY_START_OFFSET_MS) / DAY_MS) * DAY_MS +
    DAY_START_OFFSET_MS
  );
}

/**
 * Reads the SCAN_DAILY_LIMIT environment variable: a whole number, where 0
 * turns scanning off. Anything else means the default.
 */
export function parseDailyLimit(value: string | undefined): number {
  const text = value?.trim() ?? "";
  if (text === "") return DEFAULT_DAILY_LIMIT;
  const limit = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(limit)) {
    console.warn(
      `SCAN_DAILY_LIMIT is not a whole number; using ${DEFAULT_DAILY_LIMIT}`,
    );
    return DEFAULT_DAILY_LIMIT;
  }
  return limit;
}

export type ScanReservation =
  | { allowed: true }
  | { allowed: false; reason: "daily_limit" | "bill_limit" };

type Counter = Pick<
  Doc<"scanCounts">,
  "dayStart" | "count" | "halfAlertSent" | "limitAlertSent"
>;

/** The stored row (if any) and today's counter, which is 0 on a new day. */
async function getCounter(
  ctx: MutationCtx,
  sessionId: Id<"sessions"> | undefined, // undefined = the whole app
  dayStart: number,
): Promise<{ id: Id<"scanCounts"> | null; today: Counter }> {
  const row = await ctx.db
    .query("scanCounts")
    .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
    .unique();
  const today =
    row && row.dayStart === dayStart
      ? {
          dayStart,
          count: row.count,
          halfAlertSent: row.halfAlertSent,
          limitAlertSent: row.limitAlertSent,
        }
      : {
          dayStart,
          count: 0,
          halfAlertSent: undefined,
          limitAlertSent: undefined,
        };
  return { id: row?._id ?? null, today };
}

async function saveCounter(
  ctx: MutationCtx,
  sessionId: Id<"sessions"> | undefined,
  id: Id<"scanCounts"> | null,
  counter: Counter,
) {
  if (id) await ctx.db.patch(id, counter);
  else await ctx.db.insert("scanCounts", { sessionId, ...counter });
}

/**
 * Sends the "half used" or "limit reached" phone alert if it's due and hasn't
 * been sent today. Returns the counter with the alerts marked as sent. The
 * marks, not the exact count, decide, so changing the limit during the day
 * neither repeats nor skips an alert.
 */
async function sendDueAlert(
  ctx: MutationCtx,
  app: Counter,
  limit: number,
): Promise<Counter> {
  const limitDue = app.count >= limit && !app.limitAlertSent;
  const halfDue = app.count >= Math.ceil(limit / 2) && !app.halfAlertSent;
  if (!limitDue && !halfDue) return app;

  await ctx.scheduler.runAfter(0, internal.alerts.send, {
    title: limitDue
      ? "Receipt scans reached today's limit"
      : "Receipt scans at half of today's limit",
    body: [
      `Scans today: ${app.count}`,
      `Daily limit: ${limit}`,
      `Count resets: ${new Date(app.dayStart + DAY_MS).toISOString()}`,
      `Deployment: ${deploymentName()}`,
    ].join("\n"),
    priority: "default",
  });
  return {
    ...app,
    halfAlertSent: true,
    limitAlertSent: limitDue || app.limitAlertSent,
  };
}

/**
 * Check that this scan can go ahead and count it. The caller must be the
 * bill's host and the photo the one saved on the bill, with a pass from its
 * check before upload (see receipts.ts). The scan uses up the pass, so each
 * photo is scanned once. Reaching a limit is an expected result, so it's
 * returned, not thrown, isn't counted, and leaves the pass unused.
 */
export const reserve = internalMutation({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args): Promise<ScanReservation> => {
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can scan the receipt");
    }
    if (participant.sessionId !== args.sessionId) {
      throw new ConvexError("Participant not in this session");
    }
    const session = await ctx.db.get(args.sessionId);
    if (!session) {
      throw new ConvexError("Session not found");
    }
    if (session.receiptImageId !== args.storageId) {
      throw new ConvexError("Receipt image not found for this session");
    }
    const pass = await ctx.db
      .query("uploadPasses")
      .withIndex("by_session_and_photo", (q) =>
        q.eq("sessionId", args.sessionId).eq("storageId", args.storageId),
      )
      .first();
    if (!pass || Date.now() - pass._creationTime >= UPLOAD_PASS_LIFETIME_MS) {
      throw new ConvexError(
        "This photo needs a new check before it can be scanned. Choose the photo again, or add your items by hand below.",
      );
    }

    const dayStart = scanDayStart(Date.now());
    const limit = parseDailyLimit(process.env.SCAN_DAILY_LIMIT);
    const app = await getCounter(ctx, undefined, dayStart);

    if (app.today.count >= limit) {
      // The limit alert may still be due if the limit was lowered today.
      const alerted = await sendDueAlert(ctx, app.today, limit);
      if (alerted !== app.today) {
        await saveCounter(ctx, undefined, app.id, alerted);
      }
      return { allowed: false, reason: "daily_limit" };
    }

    const bill = await getCounter(ctx, args.sessionId, dayStart);
    if (bill.today.count >= BILL_DAILY_LIMIT) {
      return { allowed: false, reason: "bill_limit" };
    }

    await ctx.db.delete(pass._id);
    await saveCounter(ctx, args.sessionId, bill.id, {
      ...bill.today,
      count: bill.today.count + 1,
    });
    const counted = { ...app.today, count: app.today.count + 1 };
    await saveCounter(
      ctx,
      undefined,
      app.id,
      await sendDueAlert(ctx, counted, limit),
    );
    return { allowed: true };
  },
});
