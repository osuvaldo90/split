import { useState, useEffect, useRef } from "react";
import { useMutation } from "../lib/convex";
import { api } from "../../convex/_generated/api";
import { Id, Doc } from "../../convex/_generated/dataModel";

type ItemType = Doc<"items">;
type DraftItemType = Omit<ItemType, "_creationTime">;

interface ClaimableItemProps {
  item: ItemType | DraftItemType;
  claims: Doc<"claims">[];
  participants: Doc<"participants">[];
  currentParticipantId: Id<"participants"> | null;
  isHost: boolean;
  // Host's "Claim for" mode: taps claim/unclaim for this person instead
  claimingFor?: { _id: Id<"participants">; name: string } | null;
  // Draft mode props - item is local only, not in DB yet
  isDraft?: boolean;
  onDraftSave?: (name: string, price: number, quantity: number) => void;
  onDraftCancel?: () => void;
  onDraftChange?: (name: string, price: number, quantity: number) => void;
}

export default function ClaimableItem({
  item,
  claims,
  participants,
  currentParticipantId,
  isHost,
  claimingFor = null,
  isDraft = false,
  onDraftSave,
  onDraftCancel,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  onDraftChange: _onDraftChange,
}: ClaimableItemProps) {
  // Who a tap claims for: the current user, or the person the host is
  // claiming for
  const actingParticipantId = claimingFor?._id ?? currentParticipantId;

  // Check if that person has claimed this item
  const hasClaimed = actingParticipantId
    ? claims.some((c) => c.participantId === actingParticipantId)
    : false;

  // Edit mode state (drafts always start in edit mode, new items with empty name auto-enter edit mode)
  const [isEditing, setIsEditing] = useState(isDraft || item.name === "");

  // Local state for editing
  const [editName, setEditName] = useState(item.name);
  const [editPriceInput, setEditPriceInput] = useState(
    (item.price / 100).toFixed(2),
  );
  const [editQuantity, setEditQuantity] = useState(item.quantity);

  // Flash animation state for item updates
  const [isFlashing, setIsFlashing] = useState(false);
  const prevItemRef = useRef({ name: item.name, price: item.price });

  // Sync local state when item changes externally
  useEffect(() => {
    setEditName(item.name);
    setEditPriceInput((item.price / 100).toFixed(2));
    setEditQuantity(item.quantity);
  }, [item.name, item.price, item.quantity]);

  // Trigger flash animation when item name or price changes
  useEffect(() => {
    if (
      prevItemRef.current.name !== item.name ||
      prevItemRef.current.price !== item.price
    ) {
      setIsFlashing(true);
      const timer = setTimeout(() => setIsFlashing(false), 500);
      prevItemRef.current = { name: item.name, price: item.price };
      return () => clearTimeout(timer);
    }
  }, [item.name, item.price]);

  // Mutations
  const updateItem = useMutation(api.items.update);
  const removeItem = useMutation(api.items.remove);
  const claimItem = useMutation(api.claims.claim);
  const unclaimItem = useMutation(api.claims.unclaim);
  const unclaimByHost = useMutation(api.claims.unclaimByHost);

  // Get claimer names
  const claimerNames = claims
    .map((c) => {
      const participant = participants.find((p) => p._id === c.participantId);
      return participant?.name ?? "Unknown";
    })
    .sort();

  // Handle tap to toggle claim (disabled for drafts)
  function handleTap() {
    if (!currentParticipantId || !actingParticipantId || isEditing || isDraft)
      return;

    if (hasClaimed) {
      unclaimItem({
        itemId: item._id,
        participantId: actingParticipantId,
        callerParticipantId: currentParticipantId,
      });
    } else {
      claimItem({
        sessionId: item.sessionId,
        itemId: item._id,
        participantId: actingParticipantId,
        callerParticipantId: currentParticipantId,
      });
    }
  }

  function handleEdit(e: React.MouseEvent) {
    e.stopPropagation(); // Prevent claim toggle
    setIsEditing(true);
  }

  function handleHostUnclaim(
    e: React.MouseEvent,
    participantId: Id<"participants">,
  ) {
    e.stopPropagation(); // Prevent claim toggle
    if (!currentParticipantId) return;
    unclaimByHost({
      itemId: item._id,
      participantId,
      hostParticipantId: currentParticipantId,
    });
  }

  function handleCancel() {
    if (isDraft && onDraftCancel) {
      onDraftCancel();
    } else {
      // Reset to original values
      setEditName(item.name);
      setEditPriceInput((item.price / 100).toFixed(2));
      setEditQuantity(item.quantity);
      setIsEditing(false);
    }
  }

  async function handleSave() {
    const priceInCents = Math.round(parseFloat(editPriceInput) * 100) || 0;

    if (isDraft && onDraftSave) {
      onDraftSave(editName, priceInCents, editQuantity);
    } else {
      if (!currentParticipantId) return;
      await updateItem({
        itemId: item._id,
        participantId: currentParticipantId,
        name: editName,
        price: priceInCents,
        quantity: editQuantity,
      });
      setIsEditing(false);
    }
  }

  async function handleDelete() {
    if (isDraft && onDraftCancel) {
      // For drafts, delete is the same as cancel - just remove local state
      onDraftCancel();
    } else if (currentParticipantId) {
      // Only host can delete items (enforced by backend), but UI shows delete to all editors
      await removeItem({
        itemId: item._id,
        participantId: currentParticipantId,
      });
    }
  }

  // Edit mode - stacked layout for consistent behavior on mobile and desktop
  if (isEditing) {
    return (
      <div className="flex flex-col gap-2 p-3 bg-gray-50 dark:bg-gray-800 rounded-lg">
        {/* Row 1: Name input (full width) */}
        <input
          type="text"
          value={editName}
          onChange={(e) => setEditName(e.target.value)}
          placeholder="Item name"
          className="w-full min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
        />

        {/* Row 2: Price + Quantity (if qty > 1) + Delete */}
        <div className="flex items-center gap-2">
          {/* Price input with $ prefix */}
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-gray-500 dark:text-gray-400">$</span>
            <input
              type="text"
              inputMode="decimal"
              value={editPriceInput}
              onChange={(e) =>
                setEditPriceInput(e.target.value.replace(/[^0-9.]/g, ""))
              }
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                const value = parseFloat(e.target.value);
                if (!isNaN(value)) {
                  setEditPriceInput(value.toFixed(2));
                }
              }}
              className="w-24 min-h-[44px] px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          {/* Quantity input - only shown if quantity > 1 */}
          {editQuantity > 1 && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-gray-500 dark:text-gray-400 text-sm">
                x
              </span>
              <input
                type="number"
                value={editQuantity}
                onChange={(e) =>
                  setEditQuantity(parseInt(e.target.value, 10) || 1)
                }
                min="1"
                className="w-14 min-h-[44px] px-2 py-2 border border-gray-300 dark:border-gray-500 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>
          )}

          {/* Spacer to push delete button to right */}
          <div className="flex-1" />

          {/* Delete button */}
          <button
            onClick={handleDelete}
            className="min-h-[44px] min-w-[44px] px-3 py-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950 rounded-md transition-colors flex items-center justify-center"
            aria-label="Delete item"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path
                fillRule="evenodd"
                d="M9 2a1 1 0 00-.894.553L7.382 4H4a1 1 0 000 2v10a2 2 0 002 2h8a2 2 0 002-2V6a1 1 0 100-2h-3.382l-.724-1.447A1 1 0 0011 2H9zM7 8a1 1 0 012 0v6a1 1 0 11-2 0V8zm5-1a1 1 0 00-1 1v6a1 1 0 102 0V8a1 1 0 00-1-1z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>

        {/* Row 3: Cancel + Save buttons (equal width) */}
        <div className="flex gap-2">
          <button
            onClick={handleCancel}
            className="flex-1 min-w-0 min-h-[44px] px-3 py-2 text-gray-600 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 rounded-md transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            className="flex-1 min-w-0 min-h-[44px] px-3 py-2 text-white bg-blue-500 dark:bg-blue-600 hover:bg-blue-600 dark:hover:bg-blue-700 rounded-md transition-colors"
          >
            Save
          </button>
        </div>
      </div>
    );
  }

  // View mode - tappable for claiming
  const canClaim = currentParticipantId !== null;
  const isUnclaimed = claimerNames.length === 0;

  return (
    <div
      onClick={canClaim ? handleTap : undefined}
      className={`p-3 rounded-lg transition-all duration-300 ${
        canClaim
          ? "cursor-pointer active:bg-gray-100 dark:active:bg-gray-700"
          : ""
      } ${
        hasClaimed
          ? "bg-blue-50 dark:bg-blue-950 border-l-4 border-l-blue-500 border-y border-r border-y-blue-200 dark:border-y-blue-800 border-r-blue-200 dark:border-r-blue-800"
          : isUnclaimed
            ? "bg-white dark:bg-gray-900 border-2 border-dashed border-amber-400 dark:border-amber-600"
            : "bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
      } ${isFlashing ? "ring-2 ring-blue-400 ring-opacity-75" : ""}`}
    >
      <div className="flex justify-between items-center">
        <div>
          <span className="font-medium">{item.name}</span>
          {item.quantity > 1 && (
            <span className="text-gray-500 dark:text-gray-300 text-sm ml-2">
              x{item.quantity}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-gray-700 dark:text-gray-200">
            ${(item.price / 100).toFixed(2)}
          </span>
          <button
            onClick={handleEdit}
            className="min-h-[44px] min-w-[44px] p-2 text-gray-500 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-md transition-colors flex items-center justify-center"
            aria-label="Edit item"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-5 w-5"
              viewBox="0 0 20 20"
              fill="currentColor"
            >
              <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Claimer names */}
      {claimerNames.length > 0 && (
        <div
          data-testid="claimer-chips"
          className="mt-2 text-sm text-gray-600 dark:text-gray-300 flex flex-wrap items-center gap-1"
        >
          {claims.map((c) => {
            const participant = participants.find(
              (p) => p._id === c.participantId,
            );
            const name = participant?.name ?? "Unknown";
            // Highlight whoever a tap acts for (you, or the claim-for person)
            const isCurrentUser = c.participantId === actingParticipantId;
            return (
              <span
                key={c._id}
                className={`inline-flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-full text-xs ${
                  isCurrentUser
                    ? "bg-blue-100 dark:bg-blue-900 text-blue-700 dark:text-blue-200 font-medium"
                    : "bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300"
                }`}
              >
                <span className="truncate" title={name}>
                  {name}
                </span>
                {isHost && (
                  <button
                    onClick={(e) => handleHostUnclaim(e, c.participantId)}
                    className="shrink-0 hover:bg-gray-300 dark:hover:bg-gray-600 rounded-full p-0.5 -mr-1 transition-colors"
                    aria-label={`Remove ${name}'s claim`}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      className="h-3 w-3"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                    >
                      <path
                        fillRule="evenodd"
                        d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </button>
                )}
              </span>
            );
          })}
        </div>
      )}

      {/* Split hint: always on its own line below the claimer chips */}
      {claimerNames.length > 0 && canClaim && !hasClaimed && (
        <div className="mt-2 flex items-center gap-1 text-sm font-medium text-blue-600 dark:text-blue-300">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-4 w-4 shrink-0"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z"
              clipRule="evenodd"
            />
          </svg>
          <span className="min-w-0 break-words">
            {claimingFor
              ? `Tap to split with ${claimingFor.name}`
              : "Tap to split"}
          </span>
        </div>
      )}

      {/* Unclaimed indicator */}
      {isUnclaimed && (
        <div className="mt-2 text-sm text-amber-700 dark:text-amber-400 flex items-center gap-1">
          {canClaim && (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-4 w-4 shrink-0"
              viewBox="0 0 20 20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                fillRule="evenodd"
                d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z"
                clipRule="evenodd"
              />
            </svg>
          )}
          <span className="min-w-0 break-words">
            {!canClaim
              ? "Join to claim items"
              : claimingFor
                ? `Tap to claim for ${claimingFor.name}`
                : "Tap to claim"}
          </span>
        </div>
      )}

      {/* Not joined indicator (claimed items) */}
      {!isUnclaimed && !canClaim && (
        <div className="mt-2 text-sm text-gray-400 italic">
          Join to claim items
        </div>
      )}
    </div>
  );
}
