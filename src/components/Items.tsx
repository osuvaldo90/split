import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useOutletContext } from "react-router";
import { useMutation } from "../lib/convex";
import { api } from "../../convex/_generated/api";
import { useAddPerson } from "../lib/useAddPerson";
import { useFocusFallback } from "../lib/useFocusFallback";
import { useStartAtTop } from "../lib/useStartAtTop";
import { areItemsReplaced, findClaimTarget } from "../lib/claimTarget";
import { splitScanError, type ReceiptScanState } from "../lib/useReceiptScan";
import { FOCUS_RING } from "../lib/styles";
import { Id } from "../../convex/_generated/dataModel";
import ReceiptCapture, { type PhotoSource } from "../components/ReceiptCapture";
import ScanCard, { ScanText } from "../components/ScanCard";
import ClaimBar from "../components/ClaimBar";
import ClaimableItem from "../components/ClaimableItem";
import ReceiptImageViewer from "../components/ReceiptImageViewer";
import ParticipantsList, {
  type ParticipantsHold,
} from "../components/ParticipantsList";
import FoldedTop, {
  PEOPLE_PART_ID,
  RECEIPT_PART_ID,
} from "../components/FoldedTop";
import { Context } from "../pages/Session";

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
    receiptScan,
  } = context;

  const rootRef = useRef<HTMLDivElement>(null);
  useFocusFallback(rootRef);
  useStartAtTop();

  // Draft item state - local only until saved
  const [draftItem, setDraftItem] = useState<{
    name: string;
    price: number;
    quantity: number;
  } | null>(null);

  const [showReceiptImage, setShowReceiptImage] = useState(false);

  // Host's "Claim for" mode: item taps claim for this person, who may have
  // joined or not. Whoever takes their spot takes their place here. It ends
  // with Done, when leaving this tab, and by itself when they are removed or
  // the last item goes. It carries on when a scan replaces the items.
  const [claimingForId, setClaimingForId] = useState<Id<"participants"> | null>(
    null,
  );
  const [timesEndedByItself, setTimesEndedByItself] = useState(0);
  const claimTarget =
    claimingForId &&
    findClaimTarget(claimingForId, currentParticipantId, participants, items);
  if (claimTarget === "ended") {
    setClaimingForId(null);
    setTimesEndedByItself(timesEndedByItself + 1);
  } else if (claimTarget && claimTarget._id !== claimingForId) {
    setClaimingForId(claimTarget._id);
  }
  const claimingFor = claimTarget === "ended" ? null : claimTarget;
  // Who a tap on an item is for. While someone is chosen, never the host.
  const actingParticipantId = claimingForId
    ? (claimingFor?._id ?? null)
    : currentParticipantId;

  // When the mode ends by itself, a tap can already be on its way, meant for
  // the person it was for. When a scan replaces the items during it, a tap can
  // be meant for an old item where a new one is now. Taps that start before this
  // time do nothing.
  const ignoreTapsBeforeRef = useRef(0);
  const pressStartRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (timesEndedByItself > 0) {
      ignoreTapsBeforeRef.current = performance.now() + 1000;
    }
  }, [timesEndedByItself]);
  const previousItemsRef = useRef(items);
  useLayoutEffect(() => {
    const previousItems = previousItemsRef.current;
    previousItemsRef.current = items;
    if (claimingForId && areItemsReplaced(previousItems, items)) {
      ignoreTapsBeforeRef.current = performance.now() + 1000;
    }
  }, [items, claimingForId]);

  function isTapTooLate() {
    const start = pressStartRef.current ?? performance.now();
    pressStartRef.current = null;
    return start < ignoreTapsBeforeRef.current;
  }

  // Everyone, in the order they are shown
  const people = useMemo(
    () => [...(participants ?? [])].sort((a, b) => a.joinedAt - b.joinedAt),
    [participants],
  );

  // With items, people and receipt fold into one row and each opens under it.
  // Without items, the host scans the receipt in a card where the items will
  // go, and only people are in the row. Until it's known which of the two it
  // is, for whom, and how the host's scan is doing, neither shows.
  const topReady = Boolean(
    items &&
    people.length > 0 &&
    currentParticipantId &&
    !receiptScan.isLoading,
  );
  const hasItems = topReady && items.length > 0;
  const isEmpty = topReady && items.length === 0;

  // The people part. "folded" still waits for a confirmation to finish, and
  // "folded-after-adding" also for the name box to be empty and without focus.
  const [peopleFold, setPeopleFold] = useState<
    "open" | "folded" | "folded-after-adding"
  >("folded");
  const [peopleHold, setPeopleHold] = useState<ParticipantsHold>(null);
  // A name in the box while People is folded doesn't open it: only the list
  // itself holds People open
  const addPerson = useAddPerson(session._id, currentParticipantId);
  const isConfirming = peopleHold === "confirming";
  const peopleVisible =
    peopleFold === "open" ||
    isConfirming ||
    (peopleFold === "folded-after-adding" && peopleHold === "adding");

  // The host's receipt part, only with items. A scan keeps it open until it
  // works or its message is closed. An error can be closed with the receipt
  // button, but not a scan that is still going, nor a limit notice, which has a
  // button of its own.
  const scan = receiptScan.state;
  const [receiptOpen, setReceiptOpen] = useState(false);
  const canPick = scan.step === "idle" || scan.step === "error";
  const isScanHeld = isHost && !canPick;
  const receiptVisible =
    hasItems && isHost && (receiptOpen || scan.step !== "idle");

  // The first items fold everything, also after the bill was emptied
  const [hadItems, setHadItems] = useState(false);
  if (topReady && hasItems !== hadItems) {
    setHadItems(hasItems);
    if (hasItems) {
      setPeopleFold("folded-after-adding");
      setReceiptOpen(false);
    }
  }

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const addItem = useMutation(api.items.add);

  function handlePeopleTap() {
    if (isConfirming) return;
    if (peopleVisible) {
      setPeopleFold("folded");
    } else {
      setPeopleFold("open");
      setReceiptOpen(false);
    }
  }

  function handleReceiptTap() {
    if (!isHost) {
      setShowReceiptImage(true);
    } else if (scan.step === "error") {
      // Closes the part and the error with it, for good
      receiptScan.dismiss();
      setReceiptOpen(false);
    } else if (!isScanHeld) {
      setReceiptOpen(!receiptOpen);
      if (!receiptOpen) setPeopleFold("folded");
    }
  }

  function handleClaimingForChange(id: Id<"participants"> | null) {
    setClaimingForId(id);
    if (id) setPeopleFold("folded");
  }

  // To pick someone else, from anywhere in the list
  function handleChangePerson() {
    // Rendered right away, so there is a name to focus
    flushSync(() => {
      setPeopleFold("open");
      setReceiptOpen(false);
    });
    const isMotionReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    window.scrollTo({ top: 0, behavior: isMotionReduced ? "auto" : "smooth" });
    rootRef.current
      ?.querySelector<HTMLElement>(`#${PEOPLE_PART_ID} [aria-pressed="true"]`)
      ?.focus({ preventScroll: true });
  }

  function handlePick(source: PhotoSource) {
    const input = source === "camera" ? cameraInputRef : galleryInputRef;
    input.current?.click();
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Picking the same photo again should count as a change
    e.target.value = "";
    if (!file) return;
    // The scan itself keeps the part open; once it works, it folds
    setReceiptOpen(false);
    receiptScan.start(file);
  }

  // Got it, at the scan limit: the photo buttons again.
  // Not a tap on the receipt button, so People stays while a name is being typed.
  // Without items, the card brings its own buttons back.
  function handleDismiss() {
    receiptScan.dismiss();
    if (!hasItems) return;
    setReceiptOpen(true);
    setPeopleFold((fold) => (fold === "open" ? "folded-after-adding" : fold));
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
    <div ref={rootRef} className="p-4 space-y-4">
      <div>
        {/* Always here, so that screen readers notice when the text changes */}
        <p role="status" className="sr-only">
          {isHost && scanAnnouncement(scan)}
        </p>

        {topReady && (
          <FoldedTop
            people={people}
            isHost={isHost}
            hasItems={hasItems}
            hasPhoto={Boolean(session.receiptImageId)}
            scan={scan}
            peopleOpen={peopleVisible}
            peopleHeld={isConfirming}
            onPeopleTap={handlePeopleTap}
            receiptOpen={receiptVisible}
            receiptHeld={isScanHeld}
            onReceiptTap={handleReceiptTap}
          />
        )}

        {/* The photo pickers. Always here, because items can arrive (and fold
            the buttons away) while one is open. */}
        {isHost && (
          <>
            {/* capture="environment" opens the camera directly on Android */}
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handleFileChange}
              className="hidden"
              disabled={!canPick}
            />
            {/* No capture attribute: opens the file picker or gallery */}
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
              disabled={!canPick}
            />
          </>
        )}

        {/* People. Keeps its place in the tree when items arrive or go, so a
            name being typed keeps its text and focus. */}
        <div
          id={PEOPLE_PART_ID}
          data-focus-region="people"
          role="group"
          aria-label="People"
          hidden={!topReady || !peopleVisible}
        >
          {topReady && peopleVisible && (
            <ParticipantsList
              participants={people}
              currentParticipantId={currentParticipantId}
              isHost={isHost}
              hasItems={hasItems}
              claimingForId={claimingFor?._id ?? null}
              onClaimingForChange={handleClaimingForChange}
              onHoldChange={setPeopleHold}
              addPerson={addPerson}
            />
          )}
        </div>

        {/* Receipt, for the host of a bill with items */}
        <div
          id={RECEIPT_PART_ID}
          data-focus-region="receipt"
          role="group"
          aria-label="Receipt"
          hidden={!receiptVisible}
        >
          {receiptVisible && (
            <div className="mb-3">
              {/* Photo buttons, also while uploading, and right under an error
                  for the next try. ReceiptCapture keeps its place in the tree
                  through all of these, and with it the replace question. */}
              {(canPick || scan.step === "uploading") && (
                <div>
                  {scan.step === "error" ? (
                    <div className="mb-3 text-center">
                      <ScanText {...splitScanError(scan.message)} isError />
                    </div>
                  ) : (
                    session.receiptImageId && (
                      <div className="mb-3">
                        <p className="text-sm text-gray-600">
                          Receipt uploaded. Upload a new one to replace existing
                          items.
                        </p>
                        <button
                          onClick={() => setShowReceiptImage(true)}
                          data-focus-target="view-receipt"
                          className="text-sm text-blue-500 underline hover:text-blue-600"
                        >
                          View original receipt
                        </button>
                      </div>
                    )
                  )}
                  <ReceiptCapture
                    itemCount={items.length}
                    isUploading={scan.step === "uploading"}
                    onPick={handlePick}
                  />
                  {scan.step === "error" && session.receiptImageId && (
                    <div className="mt-1 text-center">
                      <button
                        type="button"
                        onClick={() => setShowReceiptImage(true)}
                        data-focus-target="view-receipt"
                        className={`min-h-[44px] px-4 text-sm text-blue-700 underline rounded-lg hover:text-blue-800 ${FOCUS_RING}`}
                      >
                        View original receipt
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Processing state */}
              {scan.step === "processing" && (
                <div className="text-center py-6">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
                  <p className="mt-3 text-gray-600">Analyzing receipt...</p>
                  <p className="text-sm text-gray-500 mt-1">
                    Extracting items with AI
                  </p>
                </div>
              )}

              {/* Scan limit reached: items can still be added by hand below */}
              {scan.step === "limit" && (
                <div
                  data-testid="scan-limit-notice"
                  className="p-4 text-center bg-blue-50 border border-blue-100 rounded-lg"
                >
                  <p className="font-medium text-gray-900">{scan.title}</p>
                  <p className="text-sm text-gray-600 mt-1">{scan.hint}</p>
                  <button
                    onClick={handleDismiss}
                    className="mt-3 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 font-medium rounded-lg hover:bg-gray-50 transition-colors"
                  >
                    Got it
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <ClaimBar
          name={claimingFor?.name ?? null}
          onChange={handleChangePerson}
          onDone={() => setClaimingForId(null)}
        />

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
          {isEmpty && isHost && (
            <ScanCard
              scan={scan}
              hasPhoto={Boolean(session.receiptImageId)}
              onPick={handlePick}
              onViewPhoto={() => setShowReceiptImage(true)}
              onDismissLimit={handleDismiss}
            />
          )}
          {isEmpty && !isHost && !session.receiptImageId && (
            <p className="text-sm text-gray-600">
              The host can scan the receipt. You can also add items below.
            </p>
          )}
          <div
            className="space-y-1"
            onPointerDownCapture={() => {
              pressStartRef.current = performance.now();
            }}
            onPointerCancelCapture={() => {
              pressStartRef.current = null;
            }}
          >
            {items?.map((item) => (
              <ClaimableItem
                key={item._id}
                item={item}
                claims={(claims ?? []).filter((c) => c.itemId === item._id)}
                participants={participants ?? []}
                currentParticipantId={currentParticipantId}
                actingParticipantId={actingParticipantId}
                claimingForName={claimingFor?.name}
                isTapTooLate={isTapTooLate}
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
              actingParticipantId={null}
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
        <div data-focus-region="viewer">
          <ReceiptImageViewer
            sessionId={session._id}
            storageId={session.receiptImageId}
            onClose={() => setShowReceiptImage(false)}
          />
        </div>
      )}
    </div>
  );
}

// What a screen reader says about the scan
function scanAnnouncement(scan: ReceiptScanState): string | null {
  if (scan.step === "processing") return "Analyzing receipt...";
  if (scan.step === "limit") return `${scan.title}. ${scan.hint}`;
  if (scan.step === "error") {
    const { title, hint } = splitScanError(scan.message);
    return `${title}. ${hint}`;
  }
  return null;
}
