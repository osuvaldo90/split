import { mutation, query } from "./functions";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

/** The bill's current scan, also when it's over (see receiptScans.ts). */
export async function getCurrentScan(
  ctx: QueryCtx,
  sessionId: Id<"sessions">,
): Promise<Doc<"receiptScans"> | null> {
  return await ctx.db
    .query("receiptScans")
    .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
    .unique();
}

// Generate a short-lived upload URL for receipt images. The page uploads the
// photo there, then calls receiptScans:start with its storage ID.
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    return await ctx.storage.generateUploadUrl();
  },
});

// Save an uploaded photo on the bill (host only). Only for pages loaded before
// receiptScans:start existed, which saves the photo itself: they call this and
// then actions/parseReceipt:parseReceipt.
export const saveReceiptImage = mutation({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args) => {
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can add a receipt photo");
    }
    if (participant.sessionId !== args.sessionId) {
      throw new ConvexError("Participant not in this session");
    }

    await ctx.db.patch(args.sessionId, {
      receiptImageId: args.storageId,
    });
    return args.storageId;
  },
});

// Get the serving URL for a stored receipt (with session verification)
export const getReceiptUrl = query({
  args: {
    sessionId: v.id("sessions"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args) => {
    // Verify the storageId belongs to this session
    const session = await ctx.db.get(args.sessionId);
    if (!session) {
      throw new ConvexError("Session not found");
    }
    if (session.receiptImageId !== args.storageId) {
      throw new ConvexError("Receipt image not found for this session");
    }
    return await ctx.storage.getUrl(args.storageId);
  },
});
