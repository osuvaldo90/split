import { useEffect, useRef, useState } from "react";
import { api } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { readTip, type TipType } from "../../convex/calculations";
import { useMutation } from "./convex";
import { getErrorMessage } from "./errorReporting";

/** What the tip box shows: dollars for "manual", otherwise a percentage. */
interface TipEdit {
  tipType: TipType;
  text: string;
}

function savedTip(session: Doc<"sessions">): TipEdit {
  const { tipType } = readTip(session);
  const value = session.tipValue;
  if (value === undefined) return { tipType, text: "" };
  return {
    tipType,
    text: tipType === "manual" ? (value / 100).toFixed(2) : value.toString(),
  };
}

/** The value to save, or undefined ("not set") without a number in the box. */
function parseTip({ tipType, text }: TipEdit): number | undefined {
  const value = parseFloat(text);
  if (Number.isNaN(value)) return undefined;
  return tipType === "manual" ? Math.round(value * 100) : value;
}

/**
 * State of the tip box. It shows the saved tip, following live changes, until
 * the host edits it. The edit then stays on screen until its own save is done,
 * so neither live data nor an earlier, slower save can overwrite it.
 */
export function useTipEditor(
  session: Doc<"sessions">,
  participantId: Id<"participants">,
) {
  const updateTip = useMutation(api.sessions.updateTip);
  const [edit, setEdit] = useState<TipEdit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unsavedRef = useRef<TipEdit | null>(null);
  const latestEditRef = useRef<TipEdit | null>(null);

  function change(next: TipEdit) {
    unsavedRef.current = next;
    latestEditRef.current = next;
    setEdit(next);
    setError(null);
  }

  /** Saves the edit, if there is one that isn't saved or being saved yet. */
  async function save() {
    const saving = unsavedRef.current;
    if (!saving) return;
    unsavedRef.current = null;
    let failure: string | null = null;
    try {
      await updateTip({
        sessionId: session._id,
        participantId,
        tipType: saving.tipType,
        tipValue: parseTip(saving),
      });
    } catch (err) {
      // useMutation has already reported it if it was unexpected
      failure = getErrorMessage(
        err,
        "Couldn't save the tip. Please try again.",
      );
    }
    // Back to the saved tip, unless the host has changed something since
    if (latestEditRef.current === saving) {
      setEdit(null);
      setError(failure);
    }
  }

  // Leaving the tab can remove the box without a blur event
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => () => void saveRef.current(), []);

  const shown = edit ?? savedTip(session);
  return {
    ...shown,
    tipValue: parseTip(shown),
    error,
    setText: (text: string) =>
      change({ ...shown, text: text.replace(/[^0-9.]/g, "") }),
    save,
    /** Percentages and dollars aren't comparable, so this clears the box. */
    switchUnit: (unit: "percent" | "dollars") => {
      if ((unit === "dollars") === (shown.tipType === "manual")) return;
      change({
        tipType: unit === "dollars" ? "manual" : "percent_total",
        text: "",
      });
      void save();
    },
    setTipOnTotal: (on: boolean) => {
      change({
        ...shown,
        tipType: on ? "percent_total" : "percent_subtotal",
      });
      void save();
    },
  };
}
