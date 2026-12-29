import type { MutationCtx } from "./_generated/server";
import { query, mutation } from "./functions";
import { ConvexError, v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import {
  calculateBill,
  calculateItemShare,
  readTip,
  splitBill,
  withLegacyFees,
} from "./calculations";
import { findClaimMaker } from "./claimMaker";
import { SPOT_GONE_MESSAGE, validateJoinKey, validateName } from "./validation";

// List all participants in a session
export const listBySession = query({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("participants")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
  },
});

// Get a participant by ID (for session restoration)
export const getById = query({
  args: { participantId: v.id("participants") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.participantId);
  },
});

// Moves a placeholder's claims to someone who already joined (still saying who
// made them), then deletes it
async function absorbPlaceholder(
  ctx: MutationCtx,
  joined: Doc<"participants">,
  placeholder: Doc<"participants">,
) {
  const joinedClaims = await ctx.db
    .query("claims")
    .withIndex("by_participant", (q) => q.eq("participantId", joined._id))
    .collect();
  const joinedItemIds = new Set(joinedClaims.map((c) => c.itemId));

  const placeholderClaims = await ctx.db
    .query("claims")
    .withIndex("by_participant", (q) => q.eq("participantId", placeholder._id))
    .collect();
  for (const claim of placeholderClaims) {
    if (joinedItemIds.has(claim.itemId)) {
      // Never two claims by one person on an item
      await ctx.db.delete(claim._id);
    } else {
      await ctx.db.patch(claim._id, { participantId: joined._id });
    }
  }
  // In the same update as the spot going, so a host who is claiming for the
  // spot can switch to whoever took it at once
  await ctx.db.patch(joined._id, {
    tookSpotIds: [...(joined.tookSpotIds ?? []), placeholder._id],
  });
  await ctx.db.delete(placeholder._id);
}

// Join a session, as a new participant or by taking over a placeholder the
// host added. If the same browser already joined but never got the answer (its
// joinKey says so), it carries on as that participant.
export const join = mutation({
  args: {
    sessionId: v.id("sessions"),
    name: v.string(),
    placeholderId: v.optional(v.id("participants")), // The spot they picked
    // Secret of the joining browser. Missing from old pages.
    joinKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    // Verify session exists
    const session = await ctx.db.get(args.sessionId);
    if (!session) {
      throw new ConvexError(
        "Session not found. Please check the code and try again.",
      );
    }

    // Validate and trim name
    const validatedName = validateName(args.name, "Name");
    const joinKey =
      args.joinKey === undefined ? undefined : validateJoinKey(args.joinKey);

    const existingParticipants = await ctx.db
      .query("participants")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    const nameLower = validatedName.toLowerCase();

    // Who this browser already joined as, unless the host removed them
    const savedKey =
      joinKey === undefined
        ? null
        : await ctx.db
            .query("joinKeys")
            .withIndex("by_session_and_key", (q) =>
              q.eq("sessionId", args.sessionId).eq("key", joinKey),
            )
            .unique();
    const alreadyJoined = existingParticipants.find(
      (p) => p._id === savedKey?.participantId,
    );

    // The placeholder they take over, if any: the one they picked, or else
    // the one with the name they typed (case-insensitive)
    const placeholder = existingParticipants.find(
      (p) =>
        p.addedByHost === true &&
        (args.placeholderId !== undefined
          ? p._id === args.placeholderId
          : p.name.toLowerCase() === nameLower),
    );
    if (
      args.placeholderId !== undefined &&
      !placeholder &&
      args.placeholderId !== alreadyJoined?._id // They already took it
    ) {
      throw new ConvexError(SPOT_GONE_MESSAGE);
    }

    // Check for duplicate names (case-insensitive), other placeholders included
    if (
      existingParticipants.some(
        (p) =>
          p.name.toLowerCase() === nameLower &&
          p._id !== placeholder?._id &&
          p._id !== alreadyJoined?._id,
      )
    ) {
      throw new ConvexError(
        "That name is already taken. Please choose a different name.",
      );
    }

    if (alreadyJoined) {
      if (placeholder) await absorbPlaceholder(ctx, alreadyJoined, placeholder);
      await ctx.db.patch(alreadyJoined._id, { name: validatedName });
      return alreadyJoined._id;
    }

    let participantId: Id<"participants">;
    if (placeholder) {
      // The joiner becomes that participant, with any claims the host made
      // for them, under their own spelling of the name. Clearing the flag
      // means nobody else can take the spot.
      await ctx.db.patch(placeholder._id, {
        name: validatedName,
        addedByHost: false,
      });
      participantId = placeholder._id;
    } else {
      participantId = await ctx.db.insert("participants", {
        sessionId: args.sessionId,
        name: validatedName,
        isHost: false,
        joinedAt: Date.now(),
      });
    }

    if (joinKey !== undefined) {
      await ctx.db.insert("joinKeys", {
        sessionId: args.sessionId,
        key: joinKey,
        participantId,
      });
    }
    return participantId;
  },
});

// Someone who already joined (e.g. under another name) takes over a placeholder
// the host added for them: its claims become theirs (still saying who made
// them) and it is deleted. They keep their own name.
export const takeOverPlaceholder = mutation({
  args: {
    placeholderId: v.id("participants"),
    callerParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    const caller = await ctx.db.get(args.callerParticipantId);
    if (!caller || caller.addedByHost === true) {
      throw new ConvexError("Join the bill before taking someone's spot");
    }

    const placeholder = await ctx.db.get(args.placeholderId);
    if (
      !placeholder ||
      placeholder.sessionId !== caller.sessionId ||
      placeholder.addedByHost !== true
    ) {
      throw new ConvexError("That spot was just taken or removed");
    }

    await absorbPlaceholder(ctx, caller, placeholder);
  },
});

// Host adds a participant by name (e.g. before sharing the link). The
// participant is a placeholder until someone takes it over (see join and
// takeOverPlaceholder).
export const addByHost = mutation({
  args: {
    sessionId: v.id("sessions"),
    name: v.string(),
    hostParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    const host = await ctx.db.get(args.hostParticipantId);
    if (!host || !host.isHost || host.sessionId !== args.sessionId) {
      throw new ConvexError("Only the host can add people to this bill");
    }

    const validatedName = validateName(args.name, "Name");

    const existingParticipants = await ctx.db
      .query("participants")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    const nameLower = validatedName.toLowerCase();
    if (existingParticipants.some((p) => p.name.toLowerCase() === nameLower)) {
      throw new ConvexError(
        "That name is already taken. Please choose a different name.",
      );
    }

    return await ctx.db.insert("participants", {
      sessionId: args.sessionId,
      name: validatedName,
      isHost: false,
      joinedAt: Date.now(),
      addedByHost: true,
    });
  },
});

// Host removes a participant and their claims. The host can't remove
// themselves.
export const remove = mutation({
  args: {
    participantId: v.id("participants"),
    hostParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    const host = await ctx.db.get(args.hostParticipantId);
    if (!host || !host.isHost) {
      throw new ConvexError("Only the host can remove people from this bill");
    }

    const target = await ctx.db.get(args.participantId);
    if (!target) {
      throw new ConvexError("This person is no longer on the bill");
    }
    if (target.sessionId !== host.sessionId) {
      throw new ConvexError("Only the host can remove people from this bill");
    }
    if (target._id === host._id || target.isHost) {
      throw new ConvexError("The host can't be removed from the bill");
    }

    const claims = await ctx.db
      .query("claims")
      .withIndex("by_participant", (q) =>
        q.eq("participantId", args.participantId),
      )
      .collect();
    for (const claim of claims) {
      await ctx.db.delete(claim._id);
    }
    const joinKeys = await ctx.db
      .query("joinKeys")
      .withIndex("by_participant", (q) =>
        q.eq("participantId", args.participantId),
      )
      .collect();
    for (const joinKey of joinKeys) {
      await ctx.db.delete(joinKey._id);
    }
    await ctx.db.delete(args.participantId);
  },
});

// Update participant name (requires authorization)
export const updateName = mutation({
  args: {
    participantId: v.id("participants"),
    name: v.string(),
    callerParticipantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    // Get the target participant
    const targetParticipant = await ctx.db.get(args.participantId);
    if (!targetParticipant) {
      throw new ConvexError("Participant not found");
    }

    // Get the caller's participant record
    const callerParticipant = await ctx.db.get(args.callerParticipantId);
    if (!callerParticipant) {
      throw new ConvexError("Caller participant not found");
    }

    // Verify caller is in the same session as target
    if (callerParticipant.sessionId !== targetParticipant.sessionId) {
      throw new ConvexError("Not authorized to update this participant");
    }

    // Check authorization: caller is updating self OR caller is host
    const isUpdatingSelf = args.callerParticipantId === args.participantId;
    const isHost = callerParticipant.isHost === true;

    if (!isUpdatingSelf && !isHost) {
      throw new ConvexError("Not authorized to update this participant");
    }

    // Validate and trim name
    const validatedName = validateName(args.name, "Name");

    // Check for duplicate names (case-insensitive)
    const existingParticipants = await ctx.db
      .query("participants")
      .withIndex("by_session", (q) =>
        q.eq("sessionId", targetParticipant.sessionId),
      )
      .collect();

    const nameLower = validatedName.toLowerCase();
    const duplicate = existingParticipants.find(
      (p) => p.name.toLowerCase() === nameLower && p._id !== args.participantId,
    );

    if (duplicate) {
      throw new ConvexError("That name is already taken");
    }

    await ctx.db.patch(args.participantId, {
      name: validatedName,
    });
  },
});

// Get per-participant breakdown with real-time updates
export const getTotals = query({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    // 1. Fetch all data
    const session = await ctx.db.get(args.sessionId);
    if (!session) {
      throw new ConvexError("Session not found");
    }

    // In the order they joined, host first
    const participants = (
      await ctx.db
        .query("participants")
        .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
        .collect()
    ).sort(
      (a, b) => Number(b.isHost) - Number(a.isHost) || a.joinedAt - b.joinedAt,
    );

    const items = await ctx.db
      .query("items")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    const claims = await ctx.db
      .query("claims")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    // 2. Build claim map: itemId -> its claims
    const claimsByItem = new Map<Id<"items">, Doc<"claims">[]>();
    for (const claim of claims) {
      const existing = claimsByItem.get(claim.itemId) || [];
      existing.push(claim);
      claimsByItem.set(claim.itemId, existing);
    }

    // 3. Calculate participant subtotals and track claimed items
    type ClaimedItem = {
      itemId: Id<"items">;
      itemName: string;
      sharePrice: number;
      claimCount: number;
      sharedWith: string[]; // Names of the other claimants
      claimedBy?: string; // Name of whoever claimed it for them
    };

    const participantData = new Map<
      Id<"participants">,
      { subtotal: number; itemCount: number; claimedItems: ClaimedItem[] }
    >();

    // Initialize all participants
    for (const participant of participants) {
      participantData.set(participant._id, {
        subtotal: 0,
        itemCount: 0,
        claimedItems: [],
      });
    }

    // Track unclaimed items
    const unclaimedItems: {
      itemId: Id<"items">;
      itemName: string;
      price: number;
    }[] = [];
    let groupSubtotal = 0;

    // Process each item
    for (const item of items) {
      const itemClaims = claimsByItem.get(item._id) || [];
      const claimants = itemClaims.map((c) => c.participantId);
      const itemTotal = item.price * item.quantity;

      if (claimants.length === 0) {
        // Unclaimed item
        unclaimedItems.push({
          itemId: item._id,
          itemName: item.name,
          price: itemTotal,
        });
        continue;
      }

      // Calculate shares for this item
      const shares = calculateItemShare(itemTotal, claimants.length);

      // Add to each claimant's totals
      for (let i = 0; i < claimants.length; i++) {
        const participantId = claimants[i];
        const sharePrice = shares[i];
        const data = participantData.get(participantId);

        if (data) {
          const maker = findClaimMaker(itemClaims[i], participants);
          data.subtotal += sharePrice;
          data.itemCount += 1 / claimants.length;
          data.claimedItems.push({
            itemId: item._id,
            itemName: item.name,
            sharePrice,
            claimCount: claimants.length,
            sharedWith: participants
              .filter(
                (p) => p._id !== participantId && claimants.includes(p._id),
              )
              .map((p) => p.name),
            ...(maker && { claimedBy: maker.name }),
          });
        }
      }

      groupSubtotal += itemTotal;
    }

    // 4. Fees, discounts and tip for the whole bill
    const feeTableRows = await ctx.db
      .query("fees")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    const allFees = withLegacyFees(feeTableRows, session);
    const fees = allFees
      .filter((f) => f.kind !== "discount")
      .map((f) => ({ label: f.label, amount: f.amount }));
    const { tipType, tipState } = readTip(session);
    const bill = calculateBill({
      items,
      fees: allFees,
      tipType: session.tipType,
      tipValue: session.tipValue,
    });

    // 5. Split them over the participants, plus a last part for the unclaimed
    // items, whose share isn't assigned to anyone
    const parts = participants.map((p) => participantData.get(p._id)!);
    const unclaimedTotal = unclaimedItems.reduce(
      (sum, item) => sum + item.price,
      0,
    );
    const shares = splitBill(
      bill,
      fees.map((fee) => fee.amount),
      tipType,
      [
        ...parts,
        { subtotal: unclaimedTotal, itemCount: unclaimedItems.length },
      ],
    );

    // 6. Build results
    const results = participants.map((participant, i) => ({
      participantId: participant._id,
      name: participant.name,
      isHost: participant.isHost,
      notJoined: participant.addedByHost === true,
      subtotal: parts[i].subtotal,
      tax: shares[i].fees, // Share of all fees; named "tax" for old pages
      discount: shares[i].discount, // Positive cents
      tip: shares[i].tip,
      total: shares[i].total,
      claimedItems: parts[i].claimedItems,
    }));

    return {
      participants: results,
      itemCount: items.length,
      unclaimedTotal,
      unclaimedItems,
      groupSubtotal, // Claimed items only
      wholeBill: bill.total, // Unclaimed items included
      claimedSoFar: results.reduce((sum, p) => sum + p.total, 0),
      totalTax: bill.fees, // Named "tax" for old pages
      totalDiscount: bill.discount, // After the cap
      tipType,
      tipState,
      tipValue: session.tipValue ?? 0, // tipState tells "not set" from 0
      fees,
    };
  },
});
