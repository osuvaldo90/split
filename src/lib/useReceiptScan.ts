import { useLayoutEffect, useRef, useState } from "react";
import { useAction, useMutation } from "./convex";
import { getErrorMessage, reportError } from "./errorReporting";
import { api } from "../../convex/_generated/api";
import { normalizeReceipt } from "../../convex/receiptNormalizer";
import { Id } from "../../convex/_generated/dataModel";

// Receipt processing state machine
export type ReceiptScanState =
  | { step: "idle" }
  | { step: "uploading" }
  // savingFirstItems: it worked, and is filling a bill that had no items
  | { step: "processing"; savingFirstItems?: boolean }
  | { step: "error"; message: string }
  | { step: "limit"; title: string; hint: string };

// Confidence threshold for handwritten tip pre-fill (higher than receipt validation)
const HANDWRITTEN_TIP_CONFIDENCE_THRESHOLD = 0.8;

// Map rejection reasons to user-friendly error messages
const REJECTION_MESSAGES: Record<string, { title: string; hint: string }> = {
  landscape_photo: {
    title: "This doesn't look like a receipt",
    hint: "Try taking a photo of your receipt instead",
  },
  document: {
    title: "This looks like a document, not a receipt",
    hint: "Make sure you're photographing a store receipt",
  },
  blurry: {
    title: "The image is too blurry",
    hint: "Try taking another photo with better lighting",
  },
  other: {
    title: "We couldn't recognize this as a receipt",
    hint: "Try taking a clearer photo of your receipt",
  },
  unsupported_format: {
    title: "This image format isn't supported",
    hint: "Use a JPEG, PNG, GIF or WebP photo, or take the photo with the camera button",
  },
  too_large: {
    title: "This photo is too large (over 5 MB)",
    hint: "Try a lower-resolution photo or a screenshot of the receipt",
  },
};

// Scanning has a daily limit. Reaching it is expected, so it gets a calm notice
// instead of an error.
const LIMIT_MESSAGES: Record<string, { title: string; hint: string }> = {
  daily_limit: {
    title: "Scanning is done for today",
    hint: "You can still add your items by hand below.",
  },
  bill_limit: {
    title: "This bill has used its scans for today",
    hint: "You can still add your items by hand below.",
  },
};

/** What went wrong (before the first blank line), and what to do about it. */
export function splitScanError(message: string) {
  const [title, ...rest] = message.split("\n\n");
  return rest.length > 0
    ? { title, hint: rest.join("\n\n") }
    : { title: "Something went wrong", hint: message };
}

const IDLE: ReceiptScanState = { step: "idle" };

export interface ReceiptScan {
  state: ReceiptScanState;
  /**
   * Uploads the photo and saves what the scan finds. Resolves when it's over,
   * to false if the photo couldn't be uploaded (which shows no message).
   */
  start: (file: File) => Promise<boolean>;
  /** Back to the photo buttons, after an error or a limit notice. */
  dismiss: () => void;
}

/**
 * The host's receipt scan. Used by Session.tsx, which stays mounted across
 * tabs, so leaving the Items tab doesn't lose a running scan or its message.
 */
export function useReceiptScan(
  sessionId: Id<"sessions"> | undefined,
  participantId: Id<"participants"> | null,
  itemCount: number | undefined,
): ReceiptScan {
  // By bill, so one bill's scan never shows on another
  const [states, setStates] = useState<Record<string, ReceiptScanState>>({});
  const running = useRef(new Set<string>());
  // For a running scan, which needs the count at the time it's done reading
  const latestItemCount = useRef(itemCount);
  useLayoutEffect(() => {
    latestItemCount.current = itemCount;
  }, [itemCount]);

  const generateUploadUrl = useMutation(api.receipts.generateUploadUrl);
  const saveReceiptImage = useMutation(api.receipts.saveReceiptImage);
  const parseReceipt = useAction(api.actions.parseReceipt.parseReceipt);
  const addBulk = useMutation(api.items.addBulk);
  const addBulkFees = useMutation(api.fees.addBulk);
  const updateTip = useMutation(api.sessions.updateTip);
  const updateMerchant = useMutation(api.sessions.updateMerchant);

  function setStateOf(id: Id<"sessions">, state: ReceiptScanState) {
    setStates((prev) => ({ ...prev, [id]: state }));
  }

  async function start(file: File): Promise<boolean> {
    if (!sessionId || !participantId || running.current.has(sessionId)) {
      return true;
    }
    const setState = (state: ReceiptScanState) => setStateOf(sessionId, state);
    running.current.add(sessionId);
    try {
      setState({ step: "uploading" });
      const storageId = await upload(file, sessionId, participantId);
      if (!storageId) {
        setState(IDLE);
        return false;
      }
      setState({ step: "processing" });
      await scan(storageId, sessionId, participantId, setState);
      return true;
    } finally {
      running.current.delete(sessionId);
    }
  }

  async function upload(
    file: File,
    sessionId: Id<"sessions">,
    participantId: Id<"participants">,
  ): Promise<Id<"_storage"> | null> {
    try {
      // Step 1: Get upload URL from Convex
      const uploadUrl = await generateUploadUrl();

      // Step 2: POST file to the upload URL
      const result = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      });

      if (!result.ok) {
        throw new Error(`Upload failed: ${result.statusText}`);
      }

      const { storageId } = await result.json();

      // Step 3: Save the storage ID to the session
      await saveReceiptImage({ sessionId, participantId, storageId });
      return storageId;
    } catch (error) {
      reportError(error);
      return null;
    }
  }

  // Reads the uploaded photo and saves its items directly
  async function scan(
    storageId: Id<"_storage">,
    sessionId: Id<"sessions">,
    participantId: Id<"participants">,
    setState: (state: ReceiptScanState) => void,
  ) {
    try {
      const result = await parseReceipt({
        sessionId,
        participantId,
        storageId,
      });

      if ("error" in result) {
        // Check for validation rejection (non-receipt)
        if ("rejection_reason" in result && result.rejection_reason) {
          const limit = LIMIT_MESSAGES[result.rejection_reason];
          if (limit) {
            setState({ step: "limit", ...limit });
            return;
          }
          const msg =
            REJECTION_MESSAGES[result.rejection_reason] ||
            REJECTION_MESSAGES.other;
          setState({
            step: "error",
            message: `${msg.title}\n\n${msg.hint}`,
          });
          return;
        }
        // Existing parse error handling
        const rawPreview =
          "raw" in result && result.raw
            ? `\n\nRaw response: ${result.raw.slice(0, 500)}`
            : "";
        setState({
          step: "error",
          message: `OCR failed: ${result.error}.${rawPreview}`,
        });
        return;
      }

      // Convert dollars to cents (negative lines become discounts)
      const normalized = normalizeReceipt(result);

      setState({
        step: "processing",
        savingFirstItems: latestItemCount.current === 0,
      });

      await addBulk({
        sessionId,
        items: normalized.items,
        participantId,
      });

      if (result.merchant) {
        await updateMerchant({
          sessionId,
          participantId,
          merchant: result.merchant,
        });
      }

      // Add fees and discounts from receipt
      if (normalized.fees.length > 0) {
        await addBulkFees({
          sessionId,
          participantId,
          fees: normalized.fees,
        });
      }

      // Pre-fill tip from handwritten detection (silent - no toast per user decision)
      if (
        "handwritten_tip" in result &&
        result.handwritten_tip?.detected &&
        result.handwritten_tip.amount !== null &&
        result.handwritten_tip.confidence >=
          HANDWRITTEN_TIP_CONFIDENCE_THRESHOLD
      ) {
        await updateTip({
          sessionId,
          tipType: "manual",
          tipValue: Math.round(result.handwritten_tip.amount * 100), // convert dollars to cents
          participantId,
        });
      }

      // Reset to idle - items are now visible via real-time query
      setState({ step: "idle" });
    } catch (error) {
      reportError(error);
      setState({
        step: "error",
        message: getErrorMessage(
          error,
          "Something went wrong while scanning the receipt. Please try again.",
        ),
      });
    }
  }

  return {
    state: (sessionId && states[sessionId]) || IDLE,
    start,
    dismiss: () => {
      if (sessionId) setStateOf(sessionId, IDLE);
    },
  };
}
