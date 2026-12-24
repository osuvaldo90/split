import { useState } from "react";
import { useMutation } from "../lib/convex";
import { getErrorMessage } from "../lib/errorReporting";
import { api } from "../../convex/_generated/api";
import { Id, Doc } from "../../convex/_generated/dataModel";

interface ParticipantsListProps {
  sessionId: Id<"sessions">;
  participants: Doc<"participants">[];
  currentParticipantId: Id<"participants"> | null;
  isHost: boolean;
  // Host's "Claim for" mode: the placeholder selected, if any
  claimingForId: Id<"participants"> | null;
  onClaimingForChange: (participantId: Id<"participants"> | null) => void;
}

// "Who's Here": everyone on the bill. The host can also add people by name
// (placeholders until someone takes their spot) and remove anyone but
// themselves. Tapping someone they added who hasn't joined yet selects them
// for "Claim for" mode (see Items.tsx). For everyone else, tapping one offers
// to take that spot (the host added them under another name).
export default function ParticipantsList({
  sessionId,
  participants,
  currentParticipantId,
  isHost,
  claimingForId,
  onClaimingForChange,
}: ParticipantsListProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [pendingRemovalId, setPendingRemovalId] =
    useState<Id<"participants"> | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const [pendingTakeoverId, setPendingTakeoverId] =
    useState<Id<"participants"> | null>(null);
  const [isTakingOver, setIsTakingOver] = useState(false);
  const [takeoverError, setTakeoverError] = useState<string | null>(null);

  const addParticipant = useMutation(api.participants.addByHost);
  const removeParticipant = useMutation(api.participants.remove);
  const takeOverPlaceholder = useMutation(api.participants.takeOverPlaceholder);

  const sorted = [...participants].sort((a, b) => a.joinedAt - b.joinedAt);
  // Hide the confirmation if that person is already gone
  const pendingRemoval =
    participants.find((p) => p._id === pendingRemovalId) ?? null;

  // Null for the host, and while we don't know yet who the viewer is
  const joinedGuest = isHost
    ? null
    : (participants.find((p) => p._id === currentParticipantId) ?? null);
  // Hide the confirmation if that spot is already taken or gone
  const pendingTakeover =
    participants.find(
      (p) => p._id === pendingTakeoverId && p.addedByHost === true,
    ) ?? null;

  async function handleAdd() {
    if (!currentParticipantId || !newName.trim() || isSubmitting) return;
    setIsSubmitting(true);
    setAddError(null);
    try {
      await addParticipant({
        sessionId,
        name: newName.trim(),
        hostParticipantId: currentParticipantId,
      });
      // Stay open so the host can add several people in a row
      setNewName("");
    } catch (err) {
      setAddError(getErrorMessage(err, "Failed to add person"));
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleCancelAdd() {
    setIsAdding(false);
    setNewName("");
    setAddError(null);
  }

  async function handleConfirmRemove() {
    if (!currentParticipantId || !pendingRemoval || isRemoving) return;
    setIsRemoving(true);
    setRemoveError(null);
    try {
      await removeParticipant({
        participantId: pendingRemoval._id,
        hostParticipantId: currentParticipantId,
      });
      setPendingRemovalId(null);
    } catch (err) {
      setRemoveError(getErrorMessage(err, "Failed to remove person"));
    } finally {
      setIsRemoving(false);
    }
  }

  function closeTakeover() {
    setPendingTakeoverId(null);
    setTakeoverError(null);
  }

  async function handleConfirmTakeover() {
    if (!joinedGuest || !pendingTakeover || isTakingOver) return;
    setIsTakingOver(true);
    setTakeoverError(null);
    try {
      await takeOverPlaceholder({
        placeholderId: pendingTakeover._id,
        callerParticipantId: joinedGuest._id,
      });
      setPendingTakeoverId(null);
    } catch (err) {
      setTakeoverError(getErrorMessage(err, "Failed to take this spot"));
    } finally {
      setIsTakingOver(false);
    }
  }

  return (
    <div className="mb-3">
      <h2 className="text-lg font-semibold mb-2">
        Who's Here ({participants.length})
      </h2>
      <div className="flex flex-wrap gap-1.5" data-testid="participants">
        {sorted.map((participant) => {
          const isPlaceholder = participant.addedByHost === true;
          const canClaimFor = isHost && isPlaceholder;
          const isSelected = canClaimFor && participant._id === claimingForId;
          const canRemove =
            isHost &&
            !participant.isHost &&
            participant._id !== currentParticipantId;
          return (
            <div
              key={participant._id}
              data-testid="participant-chip"
              className={`flex items-center gap-1 max-w-full min-w-0 px-2 py-0.5 rounded-full text-sm ${
                isSelected
                  ? "bg-blue-500 dark:bg-blue-600 border border-blue-500 text-white"
                  : isPlaceholder
                    ? "bg-white dark:bg-gray-900 border border-dashed border-gray-300 dark:border-gray-500"
                    : "bg-gray-100 dark:bg-gray-800"
              }`}
            >
              {canClaimFor ? (
                <button
                  onClick={() =>
                    onClaimingForChange(isSelected ? null : participant._id)
                  }
                  aria-pressed={isSelected}
                  title={
                    isSelected
                      ? `Stop claiming for ${participant.name}`
                      : `Claim items for ${participant.name}`
                  }
                  className="flex items-center gap-1 min-w-0"
                >
                  <span
                    className={`font-medium truncate ${isSelected ? "" : "text-gray-600 dark:text-gray-300"}`}
                  >
                    {participant.name}
                  </span>
                  <span
                    className={`shrink-0 text-xs italic ${isSelected ? "text-blue-100 dark:text-blue-50" : "text-gray-400"}`}
                  >
                    not joined yet
                  </span>
                </button>
              ) : joinedGuest && isPlaceholder ? (
                <button
                  onClick={() => {
                    setPendingTakeoverId(participant._id);
                    setTakeoverError(null);
                  }}
                  title={`Take ${participant.name}'s spot`}
                  className="flex items-center gap-1 min-w-0"
                >
                  <span className="font-medium truncate text-gray-600 dark:text-gray-300">
                    {participant.name}
                  </span>
                  <span className="shrink-0 text-xs text-gray-400 italic">
                    not joined yet
                  </span>
                </button>
              ) : (
                <>
                  <span
                    className={`font-medium truncate ${isPlaceholder ? "text-gray-600 dark:text-gray-300" : ""}`}
                    title={participant.name}
                  >
                    {participant.name}
                  </span>
                  {participant.isHost && (
                    <span className="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                      (host)
                    </span>
                  )}
                  {isPlaceholder && (
                    <span className="shrink-0 text-xs text-gray-400 italic">
                      not joined yet
                    </span>
                  )}
                </>
              )}
              {canRemove && (
                <button
                  onClick={() => {
                    setPendingRemovalId(participant._id);
                    setRemoveError(null);
                  }}
                  className={`shrink-0 rounded-full p-1 -mr-1 transition-colors ${
                    isSelected
                      ? "text-white hover:bg-blue-600 dark:hover:bg-blue-700"
                      : "text-gray-500 dark:text-gray-400 hover:bg-gray-300 dark:hover:bg-gray-700"
                  }`}
                  aria-label={`Remove ${participant.name} from bill`}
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
            </div>
          );
        })}
        {isHost && !isAdding && (
          <button
            onClick={() => setIsAdding(true)}
            className="px-2 py-0.5 border border-dashed border-gray-300 dark:border-gray-500 rounded-full text-sm text-gray-600 dark:text-gray-300 hover:border-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
          >
            + Add person
          </button>
        )}
      </div>

      {/* How to claim for people who haven't joined */}
      {isHost &&
        !claimingForId &&
        !isAdding &&
        participants.some((p) => p.addedByHost === true) && (
          <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
            Tap someone who hasn't joined yet to claim items for them.
          </p>
        )}

      {/* How to take a spot the host added under another name */}
      {joinedGuest &&
        !pendingTakeover &&
        participants.some((p) => p.addedByHost === true) && (
          <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
            Did the host add you under another name? Tap it to take that spot.
          </p>
        )}

      {/* Take-over confirmation */}
      {joinedGuest && pendingTakeover && (
        <div className="mt-2 p-3 bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg space-y-2">
          <p className="text-sm text-gray-800 dark:text-gray-100 break-words">
            Are you{" "}
            <span className="font-semibold">{pendingTakeover.name}</span>?
            You'll get any items claimed for {pendingTakeover.name}, and{" "}
            {pendingTakeover.name} will be removed from the bill. You'll stay{" "}
            <span className="font-semibold">{joinedGuest.name}</span>.
          </p>
          {takeoverError && (
            <p className="text-sm text-red-600 dark:text-red-400">
              {takeoverError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              onClick={closeTakeover}
              className="px-4 py-2 text-sm text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-500 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmTakeover}
              disabled={isTakingOver}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-500 dark:bg-blue-600 rounded-lg hover:bg-blue-600 dark:hover:bg-blue-700 active:bg-blue-700 dark:active:bg-blue-800 transition-colors disabled:bg-gray-300 dark:disabled:bg-gray-700 dark:disabled:text-gray-400"
            >
              {isTakingOver ? "Taking spot..." : "That's me"}
            </button>
          </div>
        </div>
      )}

      {/* The spot went away before they got it, and the confirmation with it */}
      {joinedGuest && !pendingTakeover && takeoverError && (
        <div className="mt-2 p-3 bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 rounded-lg flex items-center justify-between gap-2">
          <p className="text-sm text-red-600 dark:text-red-400">
            {takeoverError}
          </p>
          <button
            onClick={closeTakeover}
            className="shrink-0 px-4 py-2 text-sm text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-500 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
          >
            OK
          </button>
        </div>
      )}

      {/* Remove confirmation */}
      {isHost && pendingRemoval && (
        <div className="mt-2 p-3 bg-red-50 dark:bg-red-950 border border-red-200 dark:border-red-800 rounded-lg space-y-2">
          <p className="text-sm text-gray-800 dark:text-gray-100 break-words">
            Remove <span className="font-semibold">{pendingRemoval.name}</span>{" "}
            from this bill? Items they claimed will be unclaimed.
          </p>
          {removeError && (
            <p className="text-sm text-red-600 dark:text-red-400">
              {removeError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              onClick={() => {
                setPendingRemovalId(null);
                setRemoveError(null);
              }}
              className="px-4 py-2 text-sm text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-500 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmRemove}
              disabled={isRemoving}
              className="px-4 py-2 text-sm font-medium text-white bg-red-500 dark:bg-red-600 rounded-lg hover:bg-red-600 dark:hover:bg-red-700 active:bg-red-700 dark:active:bg-red-800 transition-colors disabled:bg-gray-300 dark:disabled:bg-gray-700 dark:disabled:text-gray-400"
            >
              {isRemoving ? "Removing..." : "Remove"}
            </button>
          </div>
        </div>
      )}

      {/* Add person form */}
      {isHost && isAdding && (
        <div className="mt-2 space-y-2">
          <div className="flex gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                setAddError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleAdd();
                if (e.key === "Escape") handleCancelAdd();
              }}
              placeholder="Name"
              aria-label="Person's name"
              autoCapitalize="words"
              autoFocus
              className="flex-1 min-w-0 px-3 py-2 border border-gray-300 dark:border-gray-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
            <button
              onClick={handleAdd}
              disabled={!newName.trim() || isSubmitting}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-500 dark:bg-blue-600 rounded-lg hover:bg-blue-600 dark:hover:bg-blue-700 active:bg-blue-700 dark:active:bg-blue-800 transition-colors disabled:bg-gray-300 dark:disabled:bg-gray-700 dark:disabled:text-gray-400 disabled:cursor-not-allowed"
            >
              {isSubmitting ? "Adding..." : "Add"}
            </button>
            <button
              onClick={handleCancelAdd}
              className="px-3 py-2 text-sm text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-gray-100"
            >
              Done
            </button>
          </div>
          {addError && (
            <p className="text-sm text-red-600 dark:text-red-400">{addError}</p>
          )}
          <p className="text-xs text-gray-500 dark:text-gray-400">
            They can pick this name when they join, even if they spell it
            differently.
          </p>
        </div>
      )}
    </div>
  );
}
