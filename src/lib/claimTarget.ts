import type { Doc, Id } from "../../convex/_generated/dataModel";

type Person = Doc<"participants">;

/**
 * Who the host is claiming for, by the bill as it is now: the person they
 * chose, or whoever took that person's spot since. "ended" when there is nobody
 * or nothing left to claim for, null when that isn't known (still loading).
 */
export function findClaimTarget(
  chosenId: Id<"participants">,
  hostId: Id<"participants"> | null,
  participants: Person[] | undefined,
  items: unknown[] | undefined,
): Person | "ended" | null {
  if (!participants || !items || !hostId) return null;
  const target =
    participants.find((p) => p._id === chosenId) ??
    participants.find((p) => p.tookSpotIds?.includes(chosenId));
  if (!target || target._id === hostId || items.length === 0) return "ended";
  return target;
}

/**
 * Whether a scan has put other items in the place of these: none of them is
 * left, and there are new ones.
 */
export function areItemsReplaced(
  before: Pick<Doc<"items">, "_id">[] | undefined,
  after: Pick<Doc<"items">, "_id">[] | undefined,
): boolean {
  if (!before?.length || !after?.length) return false;
  const idsBefore = new Set(before.map((item) => item._id));
  return !after.some((item) => idsBefore.has(item._id));
}
