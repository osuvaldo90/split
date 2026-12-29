import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./functions";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { HOUR_MS, recordError } from "./errors";
import { getTurnstileKeys, requireTurnstile } from "./turnstile";

/** How long after its check a photo's scan can start. */
export const UPLOAD_PASS_LIFETIME_MS = HOUR_MS;

const hostArgs = {
  sessionId: v.id("sessions"),
  participantId: v.id("participants"),
};
type HostArgs = {
  sessionId: Id<"sessions">;
  participantId: Id<"participants">;
};

async function requireHost(ctx: QueryCtx, args: HostArgs) {
  const participant = await ctx.db.get(args.participantId);
  if (!participant || !participant.isHost) {
    throw new ConvexError("Only the host can add a receipt photo");
  }
  if (participant.sessionId !== args.sessionId) {
    throw new ConvexError("Participant not in this session");
  }
}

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

// --- The quick check before a photo is uploaded (see turnstile.ts) ---
//
// While it's on: photoCheck -> check in the browser -> startUpload -> upload ->
// receiptScans:start, which uses up the photo's pass.
// While it's off: generateUploadUrl -> upload -> receiptScans:start.

/** The site key for the check, or null while the check is off. */
export const photoCheck = query({
  args: {},
  handler: async (): Promise<string | null> => {
    const { siteKey, isOn } = getTurnstileKeys();
    return isOn ? siteKey! : null;
  },
});

/** Refuses what a page does only if it doesn't know that the check is on. */
export function requireCheckOff() {
  if (getTurnstileKeys().isOn) {
    throw new ConvexError(
      "Refresh this page to scan\n\nSplit was updated after you opened it. You can also add your items by hand below.",
    );
  }
}

/**
 * Confirms a photo's check with Cloudflare (host only), then hands out a
 * short-lived upload URL and a pass for one photo.
 */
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
  handler: async (ctx, args): Promise<null> => {
    await requireHost(ctx, args);
    return null;
  },
});

/** Only for startUpload, after the check passed. */
export const issuePass = internalMutation({
  args: hostArgs,
  handler: async (ctx, args) => {
    await requireHost(ctx, args);
    const passId = await ctx.db.insert("uploadPasses", args);
    await ctx.scheduler.runAfter(
      UPLOAD_PASS_LIFETIME_MS,
      internal.receipts.deletePass,
      { passId },
    );
    return { uploadUrl: await ctx.storage.generateUploadUrl(), passId };
  },
});

/** Clears a pass that no photo used. */
export const deletePass = internalMutation({
  args: { passId: v.id("uploadPasses") },
  handler: async (ctx, { passId }): Promise<null> => {
    if (await ctx.db.get(passId)) await ctx.db.delete(passId);
    return null;
  },
});

/**
 * Uses up the pass of an uploaded photo. While the check is on, a photo needs
 * the host's own pass, from before it was uploaded.
 */
export async function takePass(
  ctx: MutationCtx,
  host: HostArgs,
  storageId: Id<"_storage">,
  passId: Id<"uploadPasses"> | undefined,
) {
  if (!getTurnstileKeys().isOn) return;
  if (!passId) return requireCheckOff();
  const pass = await ctx.db.get(passId);
  const photo = await ctx.db.system.get(storageId);
  if (
    !pass ||
    pass.sessionId !== host.sessionId ||
    pass.participantId !== host.participantId ||
    Date.now() - pass._creationTime >= UPLOAD_PASS_LIFETIME_MS ||
    !photo ||
    photo._creationTime < pass._creationTime
  ) {
    throw new ConvexError(
      "This upload has expired\n\nChoose the photo again, or add your items by hand below.",
    );
  }
  await ctx.db.delete(passId);
}

// Generate a short-lived upload URL for receipt images, while the check is off.
// The page uploads the photo there, then calls receiptScans:start with its
// storage ID.
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    requireCheckOff();
    const { siteKey, secret } = getTurnstileKeys();
    if (siteKey || secret) {
      await recordError(ctx, {
        source: "backend",
        functionName: "receipts:generateUploadUrl",
        message: `The photo check is off: ${siteKey ? "TURNSTILE_SECRET_KEY" : "TURNSTILE_SITE_KEY"} is not set`,
        clientTriggered: true,
      });
    }
    return await ctx.storage.generateUploadUrl();
  },
});

// Save an uploaded photo on the bill (host only). Only for pages loaded before
// receiptScans:start existed, which saves the photo itself: they call this and
// then actions/parseReceipt:parseReceipt.
export const saveReceiptImage = mutation({
  args: { ...hostArgs, storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    await requireHost(ctx, args);
    requireCheckOff();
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
