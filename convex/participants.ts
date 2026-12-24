import { query, mutation } from "./functions";
import { ConvexError, v } from "convex/values";
import { Id } from "./_generated/dataModel";
import {
  calculateBillDiscount,
  calculateItemShare,
  calculateTipShare,
  distributeWithRemainder,
} from "./calculations";
import { SPOT_GONE_MESSAGE, validateName } from "./validation";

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

// Join a session, as a new participant or by taking over a placeholder the
// host added
export const join = mutation({
  args: {
    sessionId: v.id("sessions"),
    name: v.string(),
    placeholderId: v.optional(v.id("participants")), // The spot they picked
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

    const existingParticipants = await ctx.db
      .query("participants")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
    const nameLower = validatedName.toLowerCase();

    // The placeholder they take over, if any: the one they picked, or else
    // the one with the name they typed (case-insensitive)
    const placeholder = existingParticipants.find(
      (p) =>
        p.addedByHost === true &&
        (args.placeholderId !== undefined
          ? p._id === args.placeholderId
          : p.name.toLowerCase() === nameLower),
    );
    if (args.placeholderId !== undefined && !placeholder) {
      throw new ConvexError(SPOT_GONE_MESSAGE);
    }

    // Check for duplicate names (case-insensitive), other placeholders included
    if (
      existingParticipants.some(
        (p) => p.name.toLowerCase() === nameLower && p._id !== placeholder?._id,
      )
    ) {
      throw new ConvexError(
        "That name is already taken. Please choose a different name.",
      );
    }

    if (placeholder) {
      // The joiner becomes that participant, with any claims the host made
      // for them, under their own spelling of the name. Clearing the flag
      // means nobody else can take the spot.
      await ctx.db.patch(placeholder._id, {
        name: validatedName,
        addedByHost: false,
      });
      return placeholder._id;
    }

    const participantId = await ctx.db.insert("participants", {
      sessionId: args.sessionId,
      name: validatedName,
      isHost: false,
      joinedAt: Date.now(),
    });
    return participantId;
  },
});

// Someone who already joined (e.g. under another name) takes over a placeholder
// the host added for them: its claims become theirs and it is deleted. They
// keep their own name.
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

    const callerClaims = await ctx.db
      .query("claims")
      .withIndex("by_participant", (q) => q.eq("participantId", caller._id))
      .collect();
    const callerItemIds = new Set(callerClaims.map((c) => c.itemId));

    const placeholderClaims = await ctx.db
      .query("claims")
      .withIndex("by_participant", (q) =>
        q.eq("participantId", placeholder._id),
      )
      .collect();
    for (const claim of placeholderClaims) {
      if (callerItemIds.has(claim.itemId)) {
        // Never two claims by one person on an item
        await ctx.db.delete(claim._id);
      } else {
        await ctx.db.patch(claim._id, { participantId: caller._id });
      }
    }
    await ctx.db.delete(placeholder._id);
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

    const participants = await ctx.db
      .query("participants")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    const items = await ctx.db
      .query("items")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    const claims = await ctx.db
      .query("claims")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    // 2. Build claim map: itemId -> array of participantIds
    const claimsByItem = new Map<Id<"items">, Id<"participants">[]>();
    for (const claim of claims) {
      const existing = claimsByItem.get(claim.itemId) || [];
      existing.push(claim.participantId);
      claimsByItem.set(claim.itemId, existing);
    }

    // 3. Calculate participant subtotals and track claimed items
    type ClaimedItem = {
      itemId: Id<"items">;
      itemName: string;
      sharePrice: number;
      claimCount: number;
    };

    const participantData = new Map<
      Id<"participants">,
      { subtotal: number; claimedItems: ClaimedItem[] }
    >();

    // Initialize all participants
    for (const participant of participants) {
      participantData.set(participant._id, { subtotal: 0, claimedItems: [] });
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
      const claimants = claimsByItem.get(item._id) || [];

      if (claimants.length === 0) {
        // Unclaimed item
        unclaimedItems.push({
          itemId: item._id,
          itemName: item.name,
          price: item.price,
        });
        continue;
      }

      // Calculate shares for this item
      const shares = calculateItemShare(item.price, claimants.length);

      // Add to each claimant's totals
      for (let i = 0; i < claimants.length; i++) {
        const participantId = claimants[i];
        const sharePrice = shares[i];
        const data = participantData.get(participantId);

        if (data) {
          data.subtotal += sharePrice;
          data.claimedItems.push({
            itemId: item._id,
            itemName: item.name,
            sharePrice,
            claimCount: claimants.length,
          });
        }
      }

      groupSubtotal += item.price;
    }

    // 4. Get fees from fees table (or fall back to legacy session.tax)
    const feesFromTable = await ctx.db
      .query("fees")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();

    // Dual-read fallback: use fees table if present, otherwise legacy tax field
    // Discount rows don't count as fees, so they never hide the legacy tax
    const feeRows = feesFromTable.filter((f) => f.kind !== "discount");
    const discountRows = feesFromTable.filter((f) => f.kind === "discount");
    let fees: { label: string; amount: number }[];
    let totalFees: number;
    if (feeRows.length > 0) {
      // Use fees from table
      fees = feeRows.map((f) => ({ label: f.label, amount: f.amount }));
      totalFees = fees.reduce((sum, fee) => sum + fee.amount, 0);
    } else if (session.tax) {
      // Fall back to legacy tax field (existing sessions)
      fees = [{ label: "Tax", amount: session.tax }];
      totalFees = session.tax;
    } else {
      // No fees
      fees = [];
      totalFees = 0;
    }

    const tipType = session.tipType ?? "percent_subtotal";
    const tipValue = session.tipValue ?? 0;

    // 5. Calculate fees for each participant and distribute remainder
    // Use TOTAL bill subtotal (all items) as denominator, not just claimed items
    // This ensures fees are proportional to participant's share of the ENTIRE bill
    const participantSubtotals = participants.map(
      (p) => participantData.get(p._id)?.subtotal ?? 0,
    );

    // Calculate total bill subtotal (all items, claimed or not)
    const billSubtotal = items.reduce((sum, item) => sum + item.price, 0);
    const claimedSubtotal = participantSubtotals.reduce((sum, s) => sum + s, 0);
    const unclaimedSubtotal = billSubtotal - claimedSubtotal;

    // Include unclaimed portion in distribution to get correct proportions
    // The unclaimed portion's share will be discarded (not assigned to anyone)
    const allSubtotals = [...participantSubtotals, unclaimedSubtotal];

    // Distribute each fee proportionally, accumulate per-participant totals
    const feeShares = participants.map(() => 0);
    for (const fee of fees) {
      const allFeeShares = distributeWithRemainder(fee.amount, allSubtotals);
      const participantFeeShares = allFeeShares.slice(0, -1); // Remove unclaimed portion
      for (let i = 0; i < participants.length; i++) {
        feeShares[i] += participantFeeShares[i];
      }
    }

    // Distribute the discount the same way (positive cents, subtracted below)
    const totalDiscount = calculateBillDiscount(discountRows, billSubtotal);
    const discountShares = distributeWithRemainder(
      totalDiscount,
      allSubtotals,
    ).slice(0, -1);

    // 6. Calculate tip based on type (always on pre-discount amounts)
    // For percent types, calculate individually; for manual, distribute with remainder
    let tipShares: number[];
    if (tipType === "manual") {
      const allTipShares = distributeWithRemainder(tipValue, allSubtotals);
      tipShares = allTipShares.slice(0, -1);
    } else {
      tipShares = participants.map((p, i) => {
        const data = participantData.get(p._id);
        if (!data) return 0;
        return calculateTipShare(
          data.subtotal,
          feeShares[i],
          groupSubtotal,
          totalFees,
          tipType,
          tipValue,
        );
      });
    }

    // 7. Build results sorted by joinedAt (host first)
    const sortedParticipants = [...participants].sort(
      (a, b) => a.joinedAt - b.joinedAt,
    );

    const results = sortedParticipants.map((participant) => {
      const originalIndex = participants.findIndex(
        (p) => p._id === participant._id,
      );
      const data = participantData.get(participant._id) || {
        subtotal: 0,
        claimedItems: [],
      };
      const tax = feeShares[originalIndex]; // Keep "tax" field name for backward compat
      const discount = discountShares[originalIndex];
      const tip = tipShares[originalIndex];

      return {
        participantId: participant._id,
        name: participant.name,
        isHost: participant.isHost,
        subtotal: data.subtotal,
        tax, // Renamed semantically to "fees" share, but keep field name for UI compat
        discount, // Share of whole-bill discounts (positive cents)
        tip,
        total: data.subtotal - discount + tax + tip,
        claimedItems: data.claimedItems,
      };
    });

    const unclaimedTotal = unclaimedItems.reduce(
      (sum, item) => sum + item.price,
      0,
    );

    return {
      participants: results,
      unclaimedTotal,
      unclaimedItems,
      groupSubtotal,
      totalTax: totalFees, // Keep "totalTax" field name for backward compat
      totalDiscount, // Applied to the whole bill, after the cap
      tipType,
      tipValue,
      fees, // NEW: Array of fees for UI display
    };
  },
});
