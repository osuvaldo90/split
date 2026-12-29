// convex/scanLimit.ts
// Receipt scanning has a daily limit: one for the whole app and one per bill.
//
// actions/parseReceipt.ts calls `reserve` right before it asks Claude to read a
// photo. Checking the limits and
// counting the scan happen in one mutation, so scans that start at the same
// time are counted one after the other. A scan stays counted if it fails.

import { v } from "convex/values";
import { internalMutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { deploymentName, HOUR_MS } from "./errors";

/** Scans per day for the whole app, unless SCAN_DAILY_LIMIT is set. */
export const DEFAULT_DAILY_LIMIT = 100;
/** Scans per day for one bill: enough for a few retakes. */
export const BILL_DAILY_LIMIT = 10;

export const DAY_MS = 24 * HOUR_MS;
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
  // "over": a newer scan has replaced this one, or the backstop has ended it
  | { allowed: false; reason: "daily_limit" | "bill_limit" | "over" };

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
 * Check that this scan can go ahead and count it. Whoever started it was
 * checked then (receiptScans.ts); here it must still be the bill's current,
 * running scan. Reaching a limit is an expected result, so it's returned, not
 * thrown, and isn't counted.
 */
export const reserve = internalMutation({
  args: { scanId: v.id("receiptScans") },
  handler: async (ctx, args): Promise<ScanReservation> => {
    const scan = await ctx.db.get(args.scanId);
    if (scan?.state.status !== "running") {
      return { allowed: false, reason: "over" };
    }
    const { sessionId } = scan;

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

    const bill = await getCounter(ctx, sessionId, dayStart);
    if (bill.today.count >= BILL_DAILY_LIMIT) {
      return { allowed: false, reason: "bill_limit" };
    }

    await saveCounter(ctx, sessionId, bill.id, {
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
