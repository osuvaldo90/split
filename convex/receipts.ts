import { mutation, query } from "./functions";
import { ConvexError, v } from "convex/values";

// Step 1: Generate a short-lived upload URL for receipt images
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    return await ctx.storage.generateUploadUrl();
  },
});

// Step 2: Save the storage ID to the session after upload (host only)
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

// Step 3: Get the serving URL for a stored receipt (with session verification)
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
