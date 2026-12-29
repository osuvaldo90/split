// convex/receiptScans.ts
// The host's receipt scans. A scan belongs to the server: once `start` has gone
// through, the bill gets the items, or the scan its own error, whatever happens
// to the host's phone.
//
//   start -> actions/parseReceipt:runScan -> save or fail
//
// `start` is a mutation because Convex sends those again after a lost
// connection, while a call to an action just fails.
//
// Only the bill's current, running scan can change anything. A new scan deletes
// the old one's row, so an older scan that finishes late finds no row and is
// dropped. If a scan never finishes, `backstop` ends it.

import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, mutation, query } from "./functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { replaceFees, validateFees } from "./fees";
import { replaceItems, validateItems } from "./items";
import { getCurrentScan, requireCheckOff, takePass } from "./receipts";
import { DAY_MS, scanDayStart } from "./scanLimit";
import { feeKind, scanFailure } from "./schema";
import { validateMoney } from "./validation";

/** How long Claude gets to read a photo, retries included. */
export const READING_DEADLINE_MS = 5 * 60 * 1000;
/** When a scan that is still running counts as dead. After the deadline. */
export const BACKSTOP_MS = 6 * 60 * 1000;

export type ScanFailure = Infer<typeof scanFailure>;

const startArgs = {
  sessionId: v.id("sessions"),
  participantId: v.id("participants"),
  storageId: v.id("_storage"),
};
type StartArgs = {
  sessionId: Id<"sessions">;
  participantId: Id<"participants">;
  storageId: Id<"_storage">;
};

async function requireHost(
  ctx: MutationCtx,
  participantId: Id<"participants">,
  sessionId: Id<"sessions">,
) {
  const participant = await ctx.db.get(participantId);
  if (!participant || !participant.isHost) {
    throw new ConvexError("Only the host can scan the receipt");
  }
  if (participant.sessionId !== sessionId) {
    throw new ConvexError("Participant not in this session");
  }
}

/** Makes a new scan the bill's current one, with its backstop. */
async function addScan(
  ctx: MutationCtx,
  { sessionId, storageId }: StartArgs,
): Promise<Id<"receiptScans">> {
  const replaced = await getCurrentScan(ctx, sessionId);
  if (replaced) await ctx.db.delete(replaced._id);
  const scanId = await ctx.db.insert("receiptScans", {
    sessionId,
    storageId,
    state: { status: "running" },
  });
  await ctx.scheduler.runAfter(BACKSTOP_MS, internal.receiptScans.backstop, {
    scanId,
  });
  return scanId;
}

/**
 * Saves an uploaded photo on the bill and scans it (host only). While the photo
 * check is on, it uses up the photo's pass (see receipts.ts).
 */
export const start = mutation({
  args: { ...startArgs, passId: v.optional(v.id("uploadPasses")) },
  handler: async (ctx, { passId, ...args }): Promise<null> => {
    await requireHost(ctx, args.participantId, args.sessionId);
    await takePass(ctx, args, args.storageId, passId);
    await ctx.db.patch(args.sessionId, { receiptImageId: args.storageId });
    const scanId = await addScan(ctx, args);
    await ctx.scheduler.runAfter(0, internal.actions.parseReceipt.runScan, {
      scanId,
      storageId: args.storageId,
    });
    return null;
  },
});

/**
 * Starts a scan for a page that calls actions/parseReceipt:parseReceipt, which
 * has saved the photo already and does the scanning itself.
 */
export const startFromOldPage = internalMutation({
  args: startArgs,
  handler: async (ctx, args): Promise<Id<"receiptScans">> => {
    await requireHost(ctx, args.participantId, args.sessionId);
    requireCheckOff();
    const session = await ctx.db.get(args.sessionId);
    if (session?.receiptImageId !== args.storageId) {
      throw new ConvexError("Receipt image not found for this session");
    }
    return await addScan(ctx, args);
  },
});

export type CurrentScan = { scanId: Id<"receiptScans"> } & (
  | { status: "running" | "done" | "dismissed" }
  | {
      status: "failed";
      failure: ScanFailure;
      /** For a limit: when the scan day it's about ends */
      shownUntil: number | null;
    }
);

/**
 * The bill's current scan, for its host. Null for anyone else: this doesn't
 * throw, because a query that throws takes the page down.
 */
export const current = query({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
  },
  handler: async (ctx, args): Promise<CurrentScan | null> => {
    const participant = await ctx.db.get(args.participantId);
    if (!participant?.isHost || participant.sessionId !== args.sessionId) {
      return null;
    }
    const scan = await getCurrentScan(ctx, args.sessionId);
    if (!scan) return null;
    const scanId = scan._id;
    const { state } = scan;
    if (state.status !== "failed") return { scanId, status: state.status };
    if (state.dismissed) return { scanId, status: "dismissed" };
    return {
      scanId,
      status: "failed",
      failure: state.failure,
      shownUntil:
        state.failure.kind === "limit"
          ? scanDayStart(state.failedAt) + DAY_MS
          : null,
    };
  },
});

/** Closes a failed scan's message for good (host only). */
export const dismiss = mutation({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    scanId: v.id("receiptScans"),
  },
  handler: async (ctx, args): Promise<null> => {
    await requireHost(ctx, args.participantId, args.sessionId);
    // A newer scan's message isn't the one the host closed
    const scan = await getCurrentScan(ctx, args.sessionId);
    if (scan?._id === args.scanId && scan.state.status === "failed") {
      await ctx.db.patch(scan._id, {
        state: { ...scan.state, dismissed: true },
      });
    }
    return null;
  },
});

async function markFailed(
  ctx: MutationCtx,
  scan: Doc<"receiptScans">,
  failure: ScanFailure,
) {
  await ctx.db.patch(scan._id, {
    state: {
      status: "failed",
      failure,
      failedAt: Date.now(),
      dismissed: false,
    },
  });
}

export type SaveResult =
  | { status: "saved" }
  | { status: "dropped" }
  | { status: "refused"; message: string };

/**
 * Saves everything a scan found, or nothing. If something in it breaks a rule
 * (e.g. a fee over the maximum), the scan fails with that rule's message.
 */
export const save = internalMutation({
  args: {
    scanId: v.id("receiptScans"),
    items: v.array(
      v.object({ name: v.string(), price: v.number(), quantity: v.number() }),
    ),
    fees: v.array(
      v.object({ label: v.string(), amount: v.number(), kind: feeKind }),
    ),
    merchant: v.union(v.string(), v.null()),
    tip: v.union(v.number(), v.null()), // In cents
  },
  handler: async (ctx, args): Promise<SaveResult> => {
    const scan = await ctx.db.get(args.scanId);
    if (scan?.state.status !== "running") return { status: "dropped" };
    const { sessionId } = scan;

    // Check all of it before changing anything
    let items, fees, tip;
    try {
      items = validateItems(args.items);
      fees = validateFees(args.fees);
      tip = args.tip === null ? null : validateMoney(args.tip, "Tip amount");
    } catch (error) {
      if (!(error instanceof ConvexError) || typeof error.data !== "string") {
        throw error;
      }
      const message = error.data;
      await markFailed(ctx, scan, { kind: "refused", message });
      return { status: "refused", message };
    }

    await replaceItems(ctx, sessionId, items);
    // What the receipt doesn't say stays as it is on the bill
    if (fees.length > 0) await replaceFees(ctx, sessionId, fees);
    if (args.merchant) {
      await ctx.db.patch(sessionId, { merchant: args.merchant });
    }
    if (tip !== null) {
      await ctx.db.patch(sessionId, { tipType: "manual", tipValue: tip });
    }
    await ctx.db.patch(scan._id, { state: { status: "done" } });
    return { status: "saved" };
  },
});

/**
 * Ends a scan that failed. Changes nothing if a newer scan replaced it
 * ("replaced") or it's over already ("over").
 */
export const fail = internalMutation({
  args: { scanId: v.id("receiptScans"), failure: scanFailure },
  handler: async (ctx, args): Promise<"failed" | "replaced" | "over"> => {
    const scan = await ctx.db.get(args.scanId);
    if (!scan) return "replaced";
    if (scan.state.status !== "running") return "over";
    await markFailed(ctx, scan, args.failure);
    return "failed";
  },
});

/** Ends a scan whose action was stopped, or never ran. */
export const backstop = internalMutation({
  args: { scanId: v.id("receiptScans") },
  handler: async (ctx, args): Promise<null> => {
    const scan = await ctx.db.get(args.scanId);
    if (scan?.state.status !== "running") return null;
    await markFailed(ctx, scan, { kind: "unexpected" });
    // On its own, so that the scan ends even if recording fails
    await ctx.scheduler.runAfter(0, internal.errors.record, {
      source: "backend",
      functionName: "actions/parseReceipt",
      message: `Receipt scan didn't finish within ${BACKSTOP_MS / 60_000} minutes`,
      clientTriggered: true, // A host starts scans
    });
    return null;
  },
});
