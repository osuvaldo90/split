import { useState } from "react";
import { ConvexError } from "convex/values";
import { useOutletContext } from "react-router";
import { useAction, useMutation } from "../lib/convex";
import { getErrorMessage, reportError } from "../lib/errorReporting";
import { api } from "../../convex/_generated/api";
import { normalizeReceipt } from "../../convex/receiptNormalizer";
import { Id } from "../../convex/_generated/dataModel";
import ReceiptCapture from "../components/ReceiptCapture";
import ClaimableItem from "../components/ClaimableItem";
import ReceiptImageViewer from "../components/ReceiptImageViewer";
import ParticipantsList from "../components/ParticipantsList";
import { updateMerchantNameInBillHistory } from "../lib/billHistory";
import { Context } from "../pages/Session";

// Receipt processing state machine
type ReceiptState =
  | { step: "idle" }
  | { step: "uploading" }
  | { step: "processing"; storageId: Id<"_storage"> }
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

export default function Items() {
  const context: Context = useOutletContext();
  const {
    participants,
    items,
    session,
    claims,
    currentParticipantId,
    isHost,
    groupSubtotal,
  } = context;

  // Draft item state - local only until saved
  const [draftItem, setDraftItem] = useState<{
    name: string;
    price: number;
    quantity: number;
  } | null>(null);

  const [receiptState, setReceiptState] = useState<ReceiptState>({
    step: "idle",
  });

  const [showReceiptImage, setShowReceiptImage] = useState(false);

  // Host's "Claim for" mode: item taps claim for this person (someone the
  // host added who hasn't joined yet). It ends by itself when they are
  // removed or someone takes over their spot, and when leaving this tab.
  const [claimingForId, setClaimingForId] = useState<Id<"participants"> | null>(
    null,
  );
  const claimingFor = isHost
    ? (participants?.find(
        (p) => p._id === claimingForId && p.addedByHost === true,
      ) ?? null)
    : null;

  // Parse receipt action and mutations for saving items directly
  const parseReceipt = useAction(api.actions.parseReceipt.parseReceipt);
  const addBulk = useMutation(api.items.addBulk);
  const addBulkFees = useMutation(api.fees.addBulk);
  const updateTip = useMutation(api.sessions.updateTip);
  const addItem = useMutation(api.items.add);
  const updateMerchant = useMutation(api.sessions.updateMerchant);

  // Handle receipt upload - triggers OCR processing and saves items directly
  async function handleReceiptUpload(storageId: Id<"_storage">) {
    if (!session) return;
    setReceiptState({ step: "processing", storageId });

    try {
      if (!currentParticipantId) {
        // Expected (shown to the user, not reported)
        throw new ConvexError("Must be joined to upload receipt");
      }
      const result = await parseReceipt({
        sessionId: session._id,
        participantId: currentParticipantId,
        storageId,
      });

      if ("error" in result) {
        // Check for validation rejection (non-receipt)
        if ("rejection_reason" in result && result.rejection_reason) {
          const limit = LIMIT_MESSAGES[result.rejection_reason];
          if (limit) {
            setReceiptState({ step: "limit", ...limit });
            return;
          }
          const msg =
            REJECTION_MESSAGES[result.rejection_reason] ||
            REJECTION_MESSAGES.other;
          setReceiptState({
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
        setReceiptState({
          step: "error",
          message: `OCR failed: ${result.error}.${rawPreview}`,
        });
        return;
      }

      // Convert dollars to cents (negative lines become discounts)
      const normalized = normalizeReceipt(result);

      await addBulk({
        sessionId: session._id,
        items: normalized.items,
        participantId: currentParticipantId,
      });

      if (result.merchant) {
        await updateMerchant({
          sessionId: session._id,
          participantId: currentParticipantId,
          merchant: result.merchant,
        });
        if (session.code) {
          updateMerchantNameInBillHistory(session.code, result.merchant);
        }
      }

      // Add fees and discounts from receipt
      if (normalized.fees.length > 0) {
        await addBulkFees({
          sessionId: session._id,
          participantId: currentParticipantId,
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
          sessionId: session._id,
          tipType: "manual",
          tipValue: Math.round(result.handwritten_tip.amount * 100), // convert dollars to cents
          participantId: currentParticipantId,
        });
      }

      // Reset to idle - items are now visible via real-time query
      setReceiptState({ step: "idle" });
    } catch (error) {
      reportError(error);
      setReceiptState({
        step: "error",
        message: getErrorMessage(
          error,
          "Something went wrong while scanning the receipt. Please try again.",
        ),
      });
    }
  }

  // Back to the capture buttons, after an error or a limit notice
  function handleDismiss() {
    setReceiptState({ step: "idle" });
  }

  // Draft item handlers
  async function handleDraftSave(
    name: string,
    price: number,
    quantity: number,
  ) {
    if (!session || !currentParticipantId) return;
    await addItem({
      sessionId: session._id,
      participantId: currentParticipantId,
      name,
      price,
      quantity,
    });
    setDraftItem(null);
  }

  function handleDraftCancel() {
    setDraftItem(null);
  }

  function handleDraftChange(name: string, price: number, quantity: number) {
    setDraftItem({ name, price, quantity });
  }

  return (
    <div className="p-4 space-y-4">
      <div>
        {/* Who's Here section */}
        {participants && participants.length > 0 && (
          <ParticipantsList
            sessionId={session._id}
            participants={participants}
            currentParticipantId={currentParticipantId}
            isHost={isHost}
            claimingForId={claimingFor?._id ?? null}
            onClaimingForChange={setClaimingForId}
          />
        )}

        {/* Receipt section */}
        <div className="mb-3">
          <h2 className="text-lg font-semibold mb-2">Receipt</h2>

          {/* Idle state: show capture UI */}
          {receiptState.step === "idle" && (
            <div>
              {session.receiptImageId && (
                <div className="mb-3">
                  <p className="text-sm text-gray-600">
                    {isHost
                      ? "Receipt uploaded. Upload a new one to replace existing items."
                      : "Receipt uploaded."}
                  </p>
                  <button
                    onClick={() => setShowReceiptImage(true)}
                    className="text-sm text-blue-500 underline hover:text-blue-600"
                  >
                    View original receipt
                  </button>
                </div>
              )}
              {isHost ? (
                <ReceiptCapture
                  sessionId={session._id}
                  participantId={currentParticipantId}
                  onUpload={handleReceiptUpload}
                />
              ) : (
                // currentParticipantId is null until it's known who this is
                currentParticipantId &&
                !session.receiptImageId && (
                  <p className="text-sm text-gray-600">
                    The host can scan the receipt. You can also add items below.
                  </p>
                )
              )}
            </div>
          )}

          {/* Uploading state */}
          {receiptState.step === "uploading" && (
            <div className="text-center py-6">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
              <p className="mt-3 text-gray-600">Uploading...</p>
            </div>
          )}

          {/* Processing state */}
          {receiptState.step === "processing" && (
            <div className="text-center py-6">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
              <p className="mt-3 text-gray-600">Analyzing receipt...</p>
              <p className="text-sm text-gray-500 mt-1">
                Extracting items with AI
              </p>
            </div>
          )}

          {/* Scan limit reached: items can still be added by hand below */}
          {receiptState.step === "limit" && (
            <div
              role="status"
              data-testid="scan-limit-notice"
              className="p-4 text-center bg-blue-50 border border-blue-100 rounded-lg"
            >
              <p className="font-medium text-gray-900">{receiptState.title}</p>
              <p className="text-sm text-gray-600 mt-1">{receiptState.hint}</p>
              <button
                onClick={handleDismiss}
                className="mt-3 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 font-medium rounded-lg hover:bg-gray-50 transition-colors"
              >
                Got it
              </button>
            </div>
          )}

          {/* Error state */}
          {receiptState.step === "error" && (
            <div className="text-center py-6">
              <div className="text-red-500 mb-3">
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  className="h-12 w-12 mx-auto"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
              </div>
              {receiptState.message.includes("\n\n") ? (
                <>
                  <p className="text-red-600 font-medium">
                    {receiptState.message.split("\n\n")[0]}
                  </p>
                  <p className="text-sm text-gray-600 mt-1">
                    {receiptState.message.split("\n\n")[1]}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-red-600 font-medium">
                    Something went wrong
                  </p>
                  <p className="text-sm text-gray-600 mt-1">
                    {receiptState.message}
                  </p>
                </>
              )}
              <button
                onClick={handleDismiss}
                className="mt-4 px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition-colors"
              >
                Try Again
              </button>
            </div>
          )}
        </div>

        {/* Items list */}
        <div className="mb-3">
          <div className="flex flex-row justify-between">
            <h2 className="text-lg font-semibold mb-2">
              Items {items && items.length > 0 ? `(${items.length})` : ""}
            </h2>
            <div className="text-sm text-gray-400 pt-1">
              {session.merchant ? session.merchant : null}
            </div>
          </div>
          {/* Claim-for banner, pinned below the sticky header while the
              item list scrolls */}
          {claimingFor && (
            <div className="sticky top-[var(--session-header-height,84px)] z-[5] -mx-4 px-4 pt-1 pb-2 bg-white">
              <div
                role="status"
                data-testid="claim-for-banner"
                className="flex items-center gap-2 p-3 bg-blue-500 text-white rounded-lg shadow-md"
              >
                <p className="flex-1 min-w-0 text-sm">
                  <span className="block truncate font-semibold">
                    Claiming for {claimingFor.name}
                  </span>
                  <span className="block break-words text-blue-100">
                    Tap items to claim them for {claimingFor.name}.
                  </span>
                </p>
                <button
                  onClick={() => setClaimingForId(null)}
                  className="shrink-0 min-h-[44px] px-4 py-2 text-sm font-semibold text-blue-600 bg-white rounded-lg hover:bg-blue-50 active:bg-blue-100 transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          )}
          <div className="space-y-1">
            {items?.map((item) => (
              <ClaimableItem
                key={item._id}
                item={item}
                claims={(claims ?? []).filter((c) => c.itemId === item._id)}
                participants={participants ?? []}
                currentParticipantId={currentParticipantId}
                isHost={isHost}
                claimingFor={claimingFor}
              />
            ))}
          </div>

          {/* Draft item - local only until saved */}
          {draftItem && (
            <ClaimableItem
              item={{
                _id: "" as Id<"items">,
                sessionId: session._id,
                name: draftItem.name,
                price: draftItem.price,
                quantity: draftItem.quantity,
              }}
              claims={[]}
              participants={participants ?? []}
              currentParticipantId={currentParticipantId}
              isHost={isHost}
              isDraft={true}
              onDraftSave={handleDraftSave}
              onDraftCancel={handleDraftCancel}
              onDraftChange={handleDraftChange}
            />
          )}

          {/* Add item button - available to all participants */}
          <button
            onClick={() => setDraftItem({ name: "", price: 0, quantity: 1 })}
            disabled={draftItem !== null}
            className={`w-full mt-2 py-3 px-4 border-2 border-dashed rounded-lg transition-colors ${
              draftItem !== null
                ? "border-gray-200 text-gray-400 cursor-not-allowed"
                : "border-gray-300 text-gray-600 hover:border-gray-400 hover:text-gray-700"
            }`}
          >
            + Add Item
          </button>

          {/* Items total */}
          {items && items.length > 0 && (
            <div className="mt-2 pt-2 border-t border-gray-200 flex justify-between items-center">
              <span className="font-medium">Items Total</span>
              <span className="font-semibold">
                ${(groupSubtotal / 100).toFixed(2)}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Receipt Image Viewer Modal */}
      {session.receiptImageId && showReceiptImage && (
        <ReceiptImageViewer
          sessionId={session._id}
          storageId={session.receiptImageId}
          onClose={() => setShowReceiptImage(false)}
        />
      )}
    </div>
  );
}
