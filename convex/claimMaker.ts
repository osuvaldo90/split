import type { Doc } from "./_generated/dataModel";

/**
 * Who claimed an item for someone else. Null if the person claimed it
 * themselves, or whoever did it isn't on the bill anymore. Also used by the
 * frontend.
 */
export function findClaimMaker(
  claim: Pick<Doc<"claims">, "participantId" | "claimedBy">,
  participants: Doc<"participants">[],
): Doc<"participants"> | null {
  if (!claim.claimedBy || claim.claimedBy === claim.participantId) return null;
  return participants.find((p) => p._id === claim.claimedBy) ?? null;
}
