// convex/errors.ts
// Error recording, grouping and alert throttling.
//
// Every failure (frontend crash, failed backend call, failed scheduled
// function, failed health check) ends up in recordError(), which:
//   1. groups it with identical errors and counts it (counts are never capped)
//   2. stores the occurrence's details (capped per hour)
//   3. sends a phone alert right away for the first occurrence of a group in
//      an hour, and rolls later ones into one hourly digest.

import { v, type Infer } from "convex/values";
import { internalAction, internalMutation, mutation } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { alertPriority, errorSource } from "./schema";

export const HOUR_MS = 60 * 60 * 1000;
// A group alerts at most once per cooldown; repeats go into the digest.
export const ALERT_COOLDOWN_MS = HOUR_MS;
// Hourly caps, in three budgets kept in separate documents:
//  - "browser": reports to errors:report, which is public (the app has no
//    login), so anyone can send anything.
//  - "publicAction": failures of public actions (e.g. receipt scans). Callers
//    can trigger these, but the error text comes from the backend.
//  - "server": failures only the backend can cause (health checks, scheduled
//    functions, internal actions).
// A flood in one budget can't use up another's alerts or cause write
// conflicts on its document. Only browser reports are ever folded into the
// overflow group, so backend-recorded errors always keep their details.
export const MAX_BROWSER_ALERTS_PER_HOUR = 10;
export const MAX_BROWSER_EVENTS_PER_HOUR = 500;
export const MAX_PUBLIC_ACTION_ALERTS_PER_HOUR = 10;
export const MAX_PUBLIC_ACTION_EVENTS_PER_HOUR = 500;
export const MAX_SERVER_ALERTS_PER_HOUR = 20;
export const MAX_SERVER_EVENTS_PER_HOUR = 500;
// Retention, enforced by the hourly job.
export const EVENT_RETENTION_MS = 30 * 24 * HOUR_MS;
export const GROUP_RETENTION_MS = 90 * 24 * HOUR_MS;
const CLEANUP_BATCH = 2000; // More than the hourly event caps combined
const DIGEST_MAX_LINES = 10;

const MAX_MESSAGE = 1000;
const MAX_STACK = 4000;
const MAX_SHORT = 300;

type Source = Infer<typeof errorSource>;
type Priority = Infer<typeof alertPriority>;

export type ErrorInput = {
  clientTriggered?: boolean;
  source: Source;
  functionName?: string;
  message: string;
  stack?: string;
  url?: string;
  userAgent?: string;
  priority?: Priority;
};

const PRIORITY_RANK: Record<Priority, number> = { low: 0, default: 1, high: 2 };

/** Remove share codes (the app's only access control) from URLs and text. */
export function redactSessionCodes(text: string): string {
  return text.replace(/\/bill\/[A-Za-z0-9]+/g, "/bill/:code");
}

/** Keep the path only (no origin, query or hash) with codes removed. */
function cleanUrl(url: string): string {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0];
  }
  return redactSessionCodes(path).slice(0, MAX_SHORT);
}

export function extractRequestId(message: string): string | undefined {
  return message.match(/\[Request ID: ([^\]\s]+)\]/)?.[1];
}

/** Collapse the parts of a message that differ between occurrences. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/\[Request ID: [^\]]+\]/g, "")
    .replace(/req_[A-Za-z0-9]+/g, "<request>") // Anthropic request IDs
    .replace(/\b[a-z0-9]{32}\b/g, "<id>") // Convex document IDs
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SHORT);
}

export function deploymentName(): string {
  const url = process.env.CONVEX_CLOUD_URL ?? "";
  return url.match(/^https?:\/\/([^.]+)/)?.[1] ?? "unknown deployment";
}

type Budget = "browser" | "publicAction" | "server";

const CAPS: Record<Budget, { alerts: number; events: number }> = {
  browser: {
    alerts: MAX_BROWSER_ALERTS_PER_HOUR,
    events: MAX_BROWSER_EVENTS_PER_HOUR,
  },
  publicAction: {
    alerts: MAX_PUBLIC_ACTION_ALERTS_PER_HOUR,
    events: MAX_PUBLIC_ACTION_EVENTS_PER_HOUR,
  },
  server: {
    alerts: MAX_SERVER_ALERTS_PER_HOUR,
    events: MAX_SERVER_EVENTS_PER_HOUR,
  },
};

async function getBudget(ctx: MutationCtx, budget: Budget, now: number) {
  const fresh = { hourStart: now, alertsThisHour: 0, eventsThisHour: 0 };
  const existing = await ctx.db
    .query("errorBudgets")
    .withIndex("by_budget", (q) => q.eq("budget", budget))
    .unique();
  if (!existing) {
    const id = await ctx.db.insert("errorBudgets", { budget, ...fresh });
    return (await ctx.db.get(id))!;
  }
  if (now - existing.hourStart >= HOUR_MS) {
    await ctx.db.patch(existing._id, fresh);
    return { ...existing, ...fresh };
  }
  return existing;
}

// Function names as getFunctionName() formats them, e.g. "items:add" or
// "actions/parseReceipt:parseReceipt". Anything else from a browser is dropped
// so the alert title can't carry arbitrary text.
const FUNCTION_NAME = /^[A-Za-z0-9_/]{1,80}:[A-Za-z0-9_]{1,80}$/;

function describe(group: Doc<"errorGroups">): string {
  return group.functionName ?? group.source;
}

export async function recordError(
  ctx: MutationCtx,
  input: ErrorInput,
): Promise<Id<"errorGroups">> {
  const now = Date.now();
  const message =
    redactSessionCodes(input.message || "Unknown error").slice(
      0,
      MAX_MESSAGE,
    ) || "Unknown error";
  const fromBrowser = input.source === "frontend";
  const budgetName: Budget = fromBrowser
    ? "browser"
    : input.clientTriggered
      ? "publicAction"
      : "server";
  const functionName =
    fromBrowser && input.functionName && !FUNCTION_NAME.test(input.functionName)
      ? undefined
      : input.functionName?.slice(0, MAX_SHORT);
  const priority: Priority =
    input.priority ?? (input.source === "healthcheck" ? "high" : "default");
  const budget = await getBudget(ctx, budgetName, now);
  const { eventsThisHour, alertsThisHour } = budget;
  const { events: eventCap, alerts: alertCap } = CAPS[budgetName];

  // Test alerts are always new so each run of errors:sendTest alerts.
  let signature = [
    input.source,
    functionName ?? "",
    normalizeMessage(message),
  ].join("|");
  if (input.source === "test") signature += `|${now}`;

  let group = await ctx.db
    .query("errorGroups")
    .withIndex("by_signature", (q) => q.eq("signature", signature))
    .unique();

  // Over the hourly cap, new kinds of browser-reported errors are counted in
  // one overflow group so a flood of distinct reports can't grow the table
  // without bound. Errors the backend detects always keep their own group.
  if (!group && fromBrowser && eventsThisHour >= eventCap) {
    signature = "overflow";
    group = await ctx.db
      .query("errorGroups")
      .withIndex("by_signature", (q) => q.eq("signature", signature))
      .unique();
  }

  let groupId: Id<"errorGroups">;
  if (group) {
    groupId = group._id;
    await ctx.db.patch(groupId, {
      count: group.count + 1,
      lastSeenAt: now,
      priority:
        PRIORITY_RANK[priority] > PRIORITY_RANK[group.priority]
          ? priority
          : group.priority,
    });
  } else {
    const isOverflow = signature === "overflow";
    groupId = await ctx.db.insert("errorGroups", {
      signature,
      source: input.source,
      functionName: isOverflow ? undefined : functionName,
      message: isOverflow
        ? "Error reports over the hourly limit (details not stored)"
        : message,
      priority,
      count: 1,
      unalertedCount: 0,
      firstSeenAt: now,
      lastSeenAt: now,
    });
  }

  if (eventsThisHour < eventCap) {
    await ctx.db.insert("errorEvents", {
      groupId,
      occurredAt: now,
      message,
      stack: input.stack
        ? redactSessionCodes(input.stack).slice(0, MAX_STACK)
        : undefined,
      url: input.url ? cleanUrl(input.url) : undefined,
      userAgent: input.userAgent?.slice(0, MAX_SHORT),
      requestId: extractRequestId(input.message),
    });
  }

  // Alert now, or leave it for the hourly digest.
  const current = (await ctx.db.get(groupId))!;
  const cooledDown =
    current.lastAlertedAt === undefined ||
    now - current.lastAlertedAt >= ALERT_COOLDOWN_MS;
  const underCap = alertsThisHour < alertCap;
  const alertNow = cooledDown && underCap;
  if (alertNow) {
    await ctx.db.patch(groupId, { lastAlertedAt: now, unalertedCount: 0 });
    await ctx.scheduler.runAfter(0, internal.alerts.send, {
      title:
        input.source === "test"
          ? "Test alert"
          : input.source === "healthcheck"
            ? `Health check failed: ${describe(current)}`
            : fromBrowser
              ? `Browser error in ${current.functionName ?? "the app"}`
              : `Error in ${describe(current)}`,
      body: [
        current.message,
        "",
        // Anyone can call errors:report, so don't trust links in the text.
        ...(fromBrowser
          ? ["Reported by a browser: unverified, don't follow links in it."]
          : []),
        `Source: ${current.source}`,
        `Seen ${current.count} time${current.count === 1 ? "" : "s"} since ${new Date(current.firstSeenAt).toISOString()}`,
        `Deployment: ${deploymentName()}`,
        `Error group: ${groupId}`,
      ].join("\n"),
      priority: current.priority,
    });
  } else {
    await ctx.db.patch(groupId, {
      unalertedCount: current.unalertedCount + 1,
    });
  }
  await ctx.db.patch(budget._id, {
    eventsThisHour: eventsThisHour + 1,
    alertsThisHour: alertsThisHour + (alertNow ? 1 : 0),
  });

  return groupId;
}

/**
 * Called by the browser for crashes and failed backend calls. Public because
 * the app has no login, so anyone can call it: recordError gives these
 * reports their own hourly caps, validates functionName, and labels the
 * alerts as unverified.
 */
export const report = mutation({
  args: {
    source: v.literal("frontend"),
    functionName: v.optional(v.string()),
    message: v.string(),
    stack: v.optional(v.string()),
    url: v.optional(v.string()),
    userAgent: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await recordError(ctx, args);
    return null;
  },
});

/**
 * For backend code (actions, health checks) to record a failure. Set
 * clientTriggered when a caller could cause it (e.g. in a public action).
 */
export const record = internalMutation({
  args: {
    source: errorSource,
    functionName: v.optional(v.string()),
    message: v.string(),
    stack: v.optional(v.string()),
    priority: v.optional(alertPriority),
    clientTriggered: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await recordError(ctx, args);
    return null;
  },
});

/**
 * Send a test alert through the whole pipeline (record → alert → ntfy):
 *   npx convex run errors:sendTest
 */
export const sendTest = internalMutation({
  args: {},
  handler: async (ctx) => {
    const groupId = await recordError(ctx, {
      source: "test",
      functionName: "errors:sendTest",
      message: `Test alert from ${deploymentName()}. If you can read this on your phone, alerts work.`,
    });
    return { groupId, topicConfigured: !!process.env.NTFY_ALERT_TOPIC };
  },
});

/**
 * Cron entry point for `hourly`. Crons don't appear in _scheduled_functions,
 * so a broken hourly job would otherwise fail silently. Running it from a
 * wrapped action means a failure is recorded and alerted (and if recording is
 * what's broken, the wrapper sends the alert directly).
 */
export const runHourly = internalAction({
  args: {},
  handler: async (ctx) => {
    await ctx.runMutation(internal.errors.hourly, {});
  },
});

/**
 * Hourly (crons.ts, via runHourly):
 *  - records scheduled functions that failed since the last run
 *  - deletes events older than 30 days and groups not seen for 90 days
 *  - sends one digest of errors that were throttled since their last alert
 */
export const hourly = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let sweep = await ctx.db.query("errorSweepState").first();
    if (!sweep) {
      const id = await ctx.db.insert("errorSweepState", { lastSweepAt: now });
      sweep = (await ctx.db.get(id))!;
    }

    // 1. Failed scheduled functions. Skipped:
    //  - alerts:send, so a broken ntfy can't alert about itself in a loop
    //  - wrapped actions, which already recorded their own failure
    //    (their error is a ConvexError marked "reported":true)
    const recent = await ctx.db.system
      .query("_scheduled_functions")
      .order("desc")
      .take(1000);
    for (const fn of recent) {
      if (
        fn.state.kind === "failed" &&
        fn.completedTime !== undefined &&
        fn.completedTime > sweep.lastSweepAt &&
        fn.completedTime <= now &&
        !fn.name.startsWith("alerts") &&
        !fn.state.error.includes('"reported":true')
      ) {
        await recordError(ctx, {
          source: "scheduled",
          functionName: fn.name,
          message: fn.state.error,
        });
      }
    }
    await ctx.db.patch(sweep._id, { lastSweepAt: now });

    // 2. Retention.
    const oldEvents = await ctx.db
      .query("errorEvents")
      .withIndex("by_creation_time", (q) =>
        q.lt("_creationTime", now - EVENT_RETENTION_MS),
      )
      .take(CLEANUP_BATCH);
    for (const event of oldEvents) await ctx.db.delete(event._id);
    const oldGroups = await ctx.db
      .query("errorGroups")
      .withIndex("by_lastSeenAt", (q) =>
        q.lt("lastSeenAt", now - GROUP_RETENTION_MS),
      )
      .take(CLEANUP_BATCH);
    for (const group of oldGroups) await ctx.db.delete(group._id);

    // 3. Digest of throttled repeats.
    const pending = await ctx.db
      .query("errorGroups")
      .withIndex("by_unalerted", (q) => q.gt("unalertedCount", 0))
      .take(500);
    if (pending.length === 0) return null;

    pending.sort((a, b) => b.unalertedCount - a.unalertedCount);
    const total = pending.reduce((sum, g) => sum + g.unalertedCount, 0);
    const lines = pending
      .slice(0, DIGEST_MAX_LINES)
      .map(
        (g) =>
          `${g.unalertedCount}x ${describe(g)}: ${g.message.slice(0, 120)}`,
      );
    if (pending.length > DIGEST_MAX_LINES) {
      lines.push(
        `...and ${pending.length - DIGEST_MAX_LINES} more error types`,
      );
    }
    const priority = pending.reduce<Priority>(
      (p, g) => (PRIORITY_RANK[g.priority] > PRIORITY_RANK[p] ? g.priority : p),
      "low",
    );
    for (const g of pending) {
      await ctx.db.patch(g._id, { unalertedCount: 0, lastAlertedAt: now });
    }
    await ctx.scheduler.runAfter(0, internal.alerts.send, {
      title: `${total} more error${total === 1 ? "" : "s"} in the last hour`,
      body: [...lines, "", `Deployment: ${deploymentName()}`].join("\n"),
      priority,
    });
    return null;
  },
});
