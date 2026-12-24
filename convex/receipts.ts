import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./functions";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { HOUR_MS } from "./errors";
import { requireTurnstile } from "./turnstile";

/** How long after its check a photo can be saved and scanned. */
export const UPLOAD_PASS_LIFETIME_MS = HOUR_MS;
const PASS_CLEANUP_BATCH = 100;

const hostArgs = {
  sessionId: v.id("sessions"),
  participantId: v.id("participants"),
};

async function requireHost(
  ctx: QueryCtx,
  args: { sessionId: Id<"sessions">; participantId: Id<"participants"> },
) {
  const participant = await ctx.db.get(args.participantId);
  if (!participant || !participant.isHost) {
    throw new ConvexError("Only the host can add a receipt photo");
  }
  if (participant.sessionId !== args.sessionId) {
    throw new ConvexError("Participant not in this session");
  }
}

// Step 1: Check the Turnstile token (host only), then hand out a short-lived
// upload URL and a pass for one photo. Every photo needs its own check.
export const startUpload = action({
  args: { ...hostArgs, token: v.string() },
  handler: async (
    ctx,
    { token, ...host },
  ): Promise<{ uploadUrl: string; passId: Id<"uploadPasses"> }> => {
    await ctx.runQuery(internal.receipts.checkHost, host);
    await requireTurnstile(ctx, token);
    return await ctx.runMutation(internal.receipts.issuePass, host);
  },
});

export const checkHost = internalQuery({
  args: hostArgs,
  handler: async (ctx, args) => {
    await requireHost(ctx, args);
    return null;
  },
});

/** Only for startUpload, after the check passed. */
export const issuePass = internalMutation({
  args: hostArgs,
  handler: async (ctx, args) => {
    await requireHost(ctx, args);

    const expired = await ctx.db
      .query("uploadPasses")
      .withIndex("by_session", (q) =>
        q
          .eq("sessionId", args.sessionId)
          .lt("_creationTime", Date.now() - UPLOAD_PASS_LIFETIME_MS),
      )
      .take(PASS_CLEANUP_BATCH);
    for (const pass of expired) await ctx.db.delete(pass._id);

    const passId = await ctx.db.insert("uploadPasses", args);
    return { uploadUrl: await ctx.storage.generateUploadUrl(), passId };
  },
});

// Step 2: Save the uploaded photo to the session (host only). The photo must
// have been uploaded after its check, and each pass holds one photo.
export const saveReceiptImage = mutation({
  args: {
    ...hostArgs,
    storageId: v.id("_storage"),
    passId: v.id("uploadPasses"),
  },
  handler: async (ctx, { storageId, passId, ...host }) => {
    await requireHost(ctx, host);

    const pass = await ctx.db.get(passId);
    if (
      !pass ||
      pass.sessionId !== host.sessionId ||
      pass.participantId !== host.participantId ||
      pass.storageId !== undefined ||
      Date.now() - pass._creationTime >= UPLOAD_PASS_LIFETIME_MS
    ) {
      throw new ConvexError(
        "This upload has expired. Choose the photo again, or add your items by hand below.",
      );
    }
    const photo = await ctx.db.system.get(storageId);
    if (!photo || photo._creationTime < pass._creationTime) {
      throw new ConvexError(
        "We couldn't find the uploaded photo. Choose the photo again, or add your items by hand below.",
      );
    }

    await ctx.db.patch(passId, { storageId });
    await ctx.db.patch(host.sessionId, { receiptImageId: storageId });
    return storageId;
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
