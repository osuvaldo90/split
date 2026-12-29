import { query, mutation } from "./functions";
import { ConvexError, v } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";

// Who the host means by this ID: that person, or whoever took their spot since.
// The host's page can still have the old ID when they tap.
async function findPersonForHost(
  ctx: QueryCtx,
  host: Doc<"participants">,
  participantId: Id<"participants">,
) {
  const participant = await ctx.db.get(participantId);
  if (participant) return participant;
  const people = await ctx.db
    .query("participants")
    .withIndex("by_session", (q) => q.eq("sessionId", host.sessionId))
    .collect();
  const taker = people.find((p) => p.tookSpotIds?.includes(participantId));
  // Never the host's own share: the tap was for someone else
  return taker && taker._id !== host._id ? taker : null;
}

// List all claims in a session (with item and participant details)
export const listBySession = query({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("claims")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
  },
});

// Get claims for a specific item
export const getByItem = query({
  args: { itemId: v.id("items") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("claims")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .collect();
  },
});

// Get claims for a specific participant
export const getByParticipant = query({
  args: { participantId: v.id("participants") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("claims")
      .withIndex("by_participant", (q) =>
        q.eq("participantId", args.participantId),
      )
      .collect();
  },
});

// Claim an item, for yourself or (host only) for anyone else on the bill
export const claim = mutation({
  args: {
    sessionId: v.id("sessions"),
    itemId: v.id("items"),
    participantId: v.id("participants"), // Who the claim is for
    callerParticipantId: v.id("participants"), // Who is making it
  },
  handler: async (ctx, args) => {
    // Verify participant and caller exist and belong to this session
    const caller = await ctx.db.get(args.callerParticipantId);
    const participant = caller?.isHost
      ? await findPersonForHost(ctx, caller, args.participantId)
      : await ctx.db.get(args.participantId);
    if (
      !participant ||
      participant.sessionId !== args.sessionId ||
      !caller ||
      caller.sessionId !== args.sessionId
    ) {
      throw new ConvexError("Not authorized to claim items in this session");
    }

    // Claiming for someone else: only the host
    const isForSomeoneElse = caller._id !== participant._id;
    if (isForSomeoneElse && !caller.isHost) {
      throw new ConvexError("Not authorized to claim for this participant");
    }

    // Verify the item is in this session
    const item = await ctx.db.get(args.itemId);
    if (!item || item.sessionId !== args.sessionId) {
      throw new ConvexError("Item not found");
    }

    // Check if already claimed by this participant
    const existing = await ctx.db
      .query("claims")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .filter((q) => q.eq(q.field("participantId"), participant._id))
      .first();

    if (existing) {
      return existing._id; // Already claimed: stays as it is, whoever made it
    }

    return await ctx.db.insert("claims", {
      sessionId: args.sessionId,
      itemId: args.itemId,
      participantId: participant._id,
      ...(isForSomeoneElse && { claimedBy: caller._id }),
    });
  },
});

// Unclaim an item (requires authorization)
export const unclaim = mutation({
  args: {
    itemId: v.id("items"),
    participantId: v.id("participants"),
    callerParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    // Get the caller's participant record
    const callerParticipant = await ctx.db.get(args.callerParticipantId);
    if (!callerParticipant) {
      throw new ConvexError("Caller participant not found");
    }

    // Caller must be in the item's session (a deleted item has no claims)
    const item = await ctx.db.get(args.itemId);
    if (item && item.sessionId !== callerParticipant.sessionId) {
      throw new ConvexError("Not authorized to unclaim for this participant");
    }

    // Check authorization: caller is unclaiming self OR caller is host
    // (the host can unclaim for anyone, including people they added)
    const isUnclaimingSelf = args.callerParticipantId === args.participantId;
    const isHost = callerParticipant.isHost === true;

    if (!isUnclaimingSelf && !isHost) {
      throw new ConvexError("Not authorized to unclaim for this participant");
    }

    const participant = isHost
      ? await findPersonForHost(ctx, callerParticipant, args.participantId)
      : callerParticipant;
    if (!participant) return; // Removed, and their claims with them

    const claim = await ctx.db
      .query("claims")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .filter((q) => q.eq(q.field("participantId"), participant._id))
      .first();

    if (claim) {
      await ctx.db.delete(claim._id);
    }
  },
});

// Unclaim an item as host (can remove anyone's claim). Only pages opened before
// the host could claim for everyone still call this: it can go in a later
// cleanup, with its tests.
export const unclaimByHost = mutation({
  args: {
    itemId: v.id("items"),
    participantId: v.id("participants"),
    hostParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    // Verify hostParticipantId is actually a host
    const host = await ctx.db.get(args.hostParticipantId);
    if (!host || !host.isHost) {
      throw new ConvexError("Only host can unclaim for others");
    }

    // Verify item exists and host's session matches item's session
    const item = await ctx.db.get(args.itemId);
    if (!item) {
      throw new ConvexError("Item not found");
    }
    if (host.sessionId !== item.sessionId) {
      throw new ConvexError("Host not in this session");
    }

    // Find and delete the claim
    const claim = await ctx.db
      .query("claims")
      .withIndex("by_item", (q) => q.eq("itemId", args.itemId))
      .filter((q) => q.eq(q.field("participantId"), args.participantId))
      .first();

    if (claim) {
      await ctx.db.delete(claim._id);
    }
  },
});
