import { useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { useMutation } from "./convex";
import { getErrorMessage } from "./errorReporting";

export type AddPerson = ReturnType<typeof useAddPerson>;

/**
 * The box where the host types the name of someone to add. Lives in Items.tsx,
 * so a typed name, its message and an add that is still running survive People
 * folding, and go with the tab.
 */
export function useAddPerson(
  sessionId: Id<"sessions">,
  hostParticipantId: Id<"participants"> | null,
) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const isAddingRef = useRef(false);
  const addParticipant = useMutation(api.participants.addByHost);

  const hasName = name.trim() !== "";

  function change(newName: string) {
    setName(newName);
    setError(null);
  }

  async function add() {
    if (!hostParticipantId || !hasName || isAddingRef.current) return;
    isAddingRef.current = true;
    setIsAdding(true);
    setError(null);
    try {
      await addParticipant({ sessionId, name: name.trim(), hostParticipantId });
      // Ready for the next person, unless the host is typing them already
      setName((current) => (current === name ? "" : current));
    } catch (err) {
      setError(getErrorMessage(err, "Failed to add person"));
    } finally {
      isAddingRef.current = false;
      setIsAdding(false);
    }
  }

  return { name, hasName, error, isAdding, change, add };
}
