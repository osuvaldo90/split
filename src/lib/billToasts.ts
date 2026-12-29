import { useCallback, useEffect, useReducer } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { findClaimMaker } from "../../convex/claimMaker";

/** What a page knows about its bill. Each part is undefined while it loads. */
export interface BillSnapshot {
  sessionId: Id<"sessions"> | undefined;
  participants: Doc<"participants">[] | undefined;
  items: Doc<"items">[] | undefined;
  claims: Doc<"claims">[] | undefined;
  /** Who is looking; null until they have joined and that's known. */
  viewerId: Id<"participants"> | null;
}

/** A pop-up that is showing (the first in the queue) or waiting its turn. */
export type QueuedToast =
  | { key: string; updates: number; kind: "joined"; name: string }
  | {
      key: string;
      /** Goes up when claims are added to it, which keeps it up for longer. */
      updates: number;
      kind: "claims";
      claimIds: Id<"claims">[];
    };

export interface ToastState {
  sessionId: Id<"sessions"> | undefined;
  openedAt: number;
  /** Everyone, and whether they are still a placeholder. Null until loaded. */
  people: Map<Id<"participants">, boolean> | null;
  /**
   * Every claim on the bill so far, whoever it is for: one that comes with a
   * spot the viewer takes is not new. Null until all is known.
   */
  claims: {
    viewerId: Id<"participants">;
    seen: Set<Id<"claims">>;
    spotsTaken: number;
  } | null;
  queue: QueuedToast[];
  nextKey: number;
}

export type ToastAction =
  | { type: "update"; bill: BillSnapshot; now: number }
  | { type: "dismiss"; key: string; updates: number };

export const NO_TOASTS: ToastState = {
  sessionId: undefined,
  openedAt: 0,
  people: null,
  claims: null,
  queue: [],
  nextKey: 1,
};

/** Works out which pop-ups an update of the bill brings, and in which order. */
export function toastReducer(
  state: ToastState,
  action: ToastAction,
): ToastState {
  if (action.type === "dismiss") {
    // Not if claims were added to it at the last moment
    return {
      ...state,
      queue: state.queue.filter(
        (t) => t.key !== action.key || t.updates !== action.updates,
      ),
    };
  }

  const { bill, now } = action;
  // Another bill starts from scratch
  if (bill.sessionId !== state.sessionId) {
    state = {
      ...NO_TOASTS,
      sessionId: bill.sessionId,
      openedAt: now,
      nextKey: state.nextKey,
    };
  }
  return updateClaims(updatePeople(state, bill), bill);
}

function updatePeople(state: ToastState, bill: BillSnapshot): ToastState {
  if (!bill.participants) return state;
  const { people, openedAt } = state;
  // People the host adds haven't joined yet, so they get no pop-up; they get
  // one when someone takes their spot by joining.
  const joined = !people?.size
    ? []
    : bill.participants.filter(
        (p) =>
          p.addedByHost !== true &&
          (people.has(p._id)
            ? people.get(p._id) === true
            : p.joinedAt > openedAt),
      );
  return {
    ...state,
    people: new Map(
      bill.participants.map((p) => [p._id, p.addedByHost === true]),
    ),
    queue: [
      ...state.queue,
      ...joined.map((p, i) => ({
        key: String(state.nextKey + i),
        updates: 0,
        kind: "joined" as const,
        name: p.name,
      })),
    ],
    nextKey: state.nextKey + joined.length,
  };
}

function updateClaims(state: ToastState, bill: BillSnapshot): ToastState {
  const { participants, items, claims, viewerId } = bill;
  const viewer = participants?.find((p) => p._id === viewerId);
  if (!participants || !items || !claims || !viewer) return state;

  const known = state.claims?.viewerId === viewer._id ? state.claims : null;
  const spotsTaken = viewer.tookSpotIds?.length ?? 0;
  // Nothing is new on the first load, nor what comes with a spot they take
  const added =
    known?.spotsTaken === spotsTaken
      ? claims
          .filter(
            (c) =>
              !known.seen.has(c._id) &&
              c.participantId === viewer._id &&
              findClaimMaker(c, participants),
          )
          .map((c) => c._id)
      : [];

  // Leave out what was undone in the meantime
  const current = new Set(
    claims.filter((c) => c.participantId === viewer._id).map((c) => c._id),
  );
  let queue = state.queue.map((t) =>
    t.kind === "claims"
      ? { ...t, claimIds: t.claimIds.filter((id) => current.has(id)) }
      : t,
  );
  let nextKey = state.nextKey;
  if (added.length > 0) {
    if (queue.some((t) => t.kind === "claims")) {
      queue = queue.map((t) =>
        t.kind === "claims"
          ? {
              ...t,
              updates: t.updates + 1,
              claimIds: [...t.claimIds, ...added],
            }
          : t,
      );
    } else {
      const key = String(nextKey++);
      queue.push({ key, updates: 0, kind: "claims", claimIds: added });
    }
  }

  return {
    ...state,
    claims: {
      viewerId: viewer._id,
      seen: new Set([...(known?.seen ?? []), ...claims.map((c) => c._id)]),
      spotsTaken,
    },
    queue: queue.filter((t) => t.kind !== "claims" || t.claimIds.length > 0),
    nextKey,
  };
}

/** The pop-up to show now: who joined, or what was claimed for the viewer. */
export type ShownToast = { key: string; updates: number } & (
  | { kind: "joined"; name: string }
  | { kind: "claims"; maker: string; itemNames: string[] }
);

/**
 * The first pop-up in the queue that still has something to say, by the bill as
 * it is now.
 */
export function toastToShow(
  queue: QueuedToast[],
  { participants = [], items = [], claims = [] }: BillSnapshot,
): ShownToast | null {
  for (const toast of queue) {
    if (toast.kind === "joined") return toast;
    const { key, updates, kind, claimIds } = toast;
    let maker = "";
    const itemNames: string[] = [];
    for (const claim of claims) {
      if (!claimIds.includes(claim._id)) continue;
      const item = items.find((i) => i._id === claim.itemId);
      const claimMaker = findClaimMaker(claim, participants);
      if (!item || !claimMaker) continue;
      maker = claimMaker.name;
      itemNames.push(item.name);
    }
    if (itemNames.length > 0) return { key, updates, kind, maker, itemNames };
  }
  return null;
}

/** Pop-ups for people who join, and for items claimed for the viewer. */
export function useBillToasts(bill: BillSnapshot) {
  const [state, dispatch] = useReducer(toastReducer, NO_TOASTS);
  const { sessionId, participants, items, claims, viewerId } = bill;
  useEffect(() => {
    dispatch({
      type: "update",
      bill: { sessionId, participants, items, claims, viewerId },
      now: Date.now(),
    });
  }, [sessionId, participants, items, claims, viewerId]);

  const toast =
    state.sessionId === sessionId ? toastToShow(state.queue, bill) : null;
  const key = toast?.key;
  const dismiss = useCallback(
    (updates: number) => {
      if (key) dispatch({ type: "dismiss", key, updates });
    },
    [key],
  );
  return { toast, dismiss };
}
