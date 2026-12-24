import { useState } from "react";
import { Id, Doc } from "../../convex/_generated/dataModel";
import { SPOT_GONE_MESSAGE } from "../../convex/validation";
import { getErrorMessage } from "./errorReporting";

interface SpotPickerOptions {
  // Everyone on the bill; undefined while loading or when there is no bill
  participants: Doc<"participants">[] | undefined;
  // The join form's name field
  name: string;
  setName: (name: string) => void;
}

function sameName(a: string, b: string) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * State for picking a spot the host added (someone who hasn't joined yet) on
 * a join form. Shown by SpotPicker.tsx; used by JoinGate and Home.
 */
export function useSpotPicker({
  participants = [],
  name,
  setName,
}: SpotPickerOptions) {
  // The spot the joiner tapped. Kept even if it disappears from the bill, so
  // joining gets the server's "just taken" error instead of silently adding a
  // new person.
  const [pickedId, setPickedId] = useState<Id<"participants"> | null>(null);
  // The name a pick last put in the name field
  const [filledName, setFilledName] = useState<string | null>(null);

  const spots = participants
    .filter((p) => p.addedByHost === true)
    .sort((a, b) => a.joinedAt - b.joinedAt);

  // With nothing tapped, typing a spot's exact name selects it, the same as
  // tapping it.
  const selectedSpot =
    spots.find((p) =>
      pickedId ? p._id === pickedId : sameName(p.name, name),
    ) ?? null;

  function toggleSpot(spot: Doc<"participants">) {
    if (spot._id === selectedSpot?._id) {
      setPickedId(null);
      // Leaving the name in the field would still take the spot
      if (sameName(name, spot.name)) setName("");
      return;
    }
    // Keep the joiner's own name, but not one that belongs to the spot they
    // are switching from
    if (
      !name.trim() ||
      name === filledName ||
      (selectedSpot && sameName(name, selectedSpot.name))
    ) {
      setName(spot.name);
      setFilledName(spot.name);
    }
    setPickedId(spot._id);
  }

  // Forget the pick, and the name it filled in (the form is now for another
  // bill)
  function reset() {
    if (name === filledName) setName("");
    setFilledName(null);
    setPickedId(null);
  }

  // Once the joiner has been told the spot is gone, let them join without it (a
  // spot selected by name alone drops off the live list by itself)
  function handleJoinError(error: unknown) {
    if (getErrorMessage(error, "") === SPOT_GONE_MESSAGE) setPickedId(null);
  }

  return {
    spots,
    selectedSpot,
    hostName: participants.find((p) => p.isHost)?.name,
    // For participants.join: the tapped spot, or the one the typed name selects
    placeholderId: pickedId ?? selectedSpot?._id,
    toggleSpot,
    reset,
    handleJoinError,
  };
}
