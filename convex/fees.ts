import { query, mutation } from "./functions";
import { ConvexError, v, type Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { getCurrentScan } from "./receipts";
import { feeKind } from "./schema";
import { validateMoney } from "./validation";

// Max label length for fee labels
const MAX_FEE_LABEL_LENGTH = 100;

// Max fees per session for bulk operations
const MAX_FEES_PER_SESSION = 50;

type FeeKind = Infer<typeof feeKind>;

/** What to call the row in error messages. */
function kindName(kind: FeeKind | undefined): string {
  return kind === "discount" ? "Discount" : "Fee";
}

/**
 * Validate and trim a fee label.
 * Fee labels are the exact text from receipts (e.g., "Philadelphia Liquor Tax").
 */
function validateFeeLabel(label: string, kind: FeeKind | undefined): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) {
    throw new ConvexError(`${kindName(kind)} label cannot be empty`);
  }
  if (trimmed.length > MAX_FEE_LABEL_LENGTH) {
    throw new ConvexError(
      `${kindName(kind)} label cannot exceed ${MAX_FEE_LABEL_LENGTH} characters`,
    );
  }
  return trimmed;
}

interface FeeInput {
  label: string;
  amount: number; // In cents
  kind?: FeeKind;
}

/** Checks a list of fees and discounts from a receipt. */
export function validateFees(fees: FeeInput[]): FeeInput[] {
  // Validate array length to prevent DoS
  if (fees.length > MAX_FEES_PER_SESSION) {
    throw new ConvexError(`Too many fees (max ${MAX_FEES_PER_SESSION})`);
  }
  return fees.map((fee) => ({
    label: validateFeeLabel(fee.label, fee.kind),
    amount: validateMoney(fee.amount, `${kindName(fee.kind)} amount`),
    kind: fee.kind,
  }));
}

/** Replaces all of a bill's fees and discounts with ones that were checked. */
export async function replaceFees(
  ctx: MutationCtx,
  sessionId: Id<"sessions">,
  fees: FeeInput[],
): Promise<Id<"fees">[]> {
  // Delete all existing fees for this session
  const existingFees = await ctx.db
    .query("fees")
    .withIndex("by_session", (q) => q.eq("sessionId", sessionId))
    .collect();

  for (const fee of existingFees) {
    await ctx.db.delete(fee._id);
  }

  // Insert the new fees
  const feeIds = [];
  for (const { label, amount, kind } of fees) {
    feeIds.push(
      await ctx.db.insert("fees", { sessionId, label, amount, kind }),
    );
  }
  return feeIds;
}

// List all fees in a session
export const listBySession = query({
  args: { sessionId: v.id("sessions") },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("fees")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .collect();
  },
});

// Add a fee or whole-bill discount (host only)
export const add = mutation({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    label: v.string(),
    amount: v.number(),
    kind: v.optional(feeKind),
  },
  handler: async (ctx, args) => {
    // Verify participant exists and is host
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can add fees");
    }

    // Verify participant's session matches the target session
    if (participant.sessionId !== args.sessionId) {
      throw new ConvexError("Participant not in this session");
    }

    // Validate inputs
    const validatedLabel = validateFeeLabel(args.label, args.kind);
    const validatedAmount = validateMoney(
      args.amount,
      `${kindName(args.kind)} amount`,
    );

    const feeId = await ctx.db.insert("fees", {
      sessionId: args.sessionId,
      label: validatedLabel,
      amount: validatedAmount,
      kind: args.kind,
    });
    return feeId;
  },
});

// Bulk add fees and discounts (from OCR) - replaces the existing ones for the session (host only).
// Only for pages loaded before the server saved scans itself. Changes nothing on
// a bill the server has scanned (see items:addBulk).
export const addBulk = mutation({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    fees: v.array(
      v.object({
        label: v.string(),
        amount: v.number(),
        kind: v.optional(feeKind),
      }),
    ),
  },
  handler: async (ctx, args) => {
    // Verify participant is host
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can replace all fees");
    }

    // Verify participant's session matches the target session
    if (participant.sessionId !== args.sessionId) {
      throw new ConvexError("Participant not in this session");
    }

    // Validate all fees before making any changes
    const fees = validateFees(args.fees);

    if (await getCurrentScan(ctx, args.sessionId)) return [];
    return await replaceFees(ctx, args.sessionId, fees);
  },
});

// Update a fee (host only)
export const update = mutation({
  args: {
    feeId: v.id("fees"),
    participantId: v.id("participants"),
    label: v.optional(v.string()),
    amount: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    // Verify fee exists
    const fee = await ctx.db.get(args.feeId);
    if (!fee) {
      throw new ConvexError("Fee not found");
    }

    // Verify participant exists and is host
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can update fees");
    }

    // Verify participant's session matches the fee's session
    if (participant.sessionId !== fee.sessionId) {
      throw new ConvexError("Participant not in this session");
    }

    // Validate and build updates
    const updates: Record<string, unknown> = {};
    if (args.label !== undefined) {
      updates.label = validateFeeLabel(args.label, fee.kind);
    }
    if (args.amount !== undefined) {
      updates.amount = validateMoney(
        args.amount,
        `${kindName(fee.kind)} amount`,
      );
    }

    await ctx.db.patch(args.feeId, updates);
  },
});

// Remove a fee (host only)
export const remove = mutation({
  args: {
    feeId: v.id("fees"),
    participantId: v.id("participants"),
  },
  handler: async (ctx, args) => {
    // Verify fee exists
    const fee = await ctx.db.get(args.feeId);
    if (!fee) {
      throw new ConvexError("Fee not found");
    }

    // Verify participant exists and is host
    const participant = await ctx.db.get(args.participantId);
    if (!participant || !participant.isHost) {
      throw new ConvexError("Only the host can remove fees");
    }

    // Verify participant's session matches the fee's session
    if (participant.sessionId !== fee.sessionId) {
      throw new ConvexError("Participant not in this session");
    }

    await ctx.db.delete(args.feeId);
  },
});
