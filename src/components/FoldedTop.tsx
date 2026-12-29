import type { ReactNode } from "react";
import { Doc } from "../../convex/_generated/dataModel";
import type { ReceiptScanState } from "../lib/useReceiptScan";
import { FOCUS_RING } from "../lib/styles";

// The parts the buttons open, rendered by Items.tsx
export const PEOPLE_PART_ID = "people-part";
export const RECEIPT_PART_ID = "receipt-part";

interface FoldedTopProps {
  // In the order to show them
  people: Doc<"participants">[];
  isHost: boolean;
  hasItems: boolean;
  hasPhoto: boolean;
  // The host's. Always idle for a guest.
  scan: ReceiptScanState;
  peopleOpen: boolean;
  // Held: open until something in it is finished, so tapping doesn't close it
  peopleHeld: boolean;
  onPeopleTap: () => void;
  receiptOpen: boolean;
  receiptHeld: boolean;
  onReceiptTap: () => void;
}

// The people and receipt parts fold into this row. For the host, Receipt is only
// here with items: without them, the scan card does its job. For a guest, it
// opens the photo, so there is nothing to unfold.
export default function FoldedTop({
  people,
  isHost,
  hasItems,
  hasPhoto,
  scan,
  peopleOpen,
  peopleHeld,
  onPeopleTap,
  receiptOpen,
  receiptHeld,
  onReceiptTap,
}: FoldedTopProps) {
  const notJoined = people.filter((p) => p.addedByHost === true).length;
  // Folded, the host's box says what it's for once there is something to claim
  // and someone to claim it for
  const offersClaiming = isHost && hasItems && people.length > 1 && !peopleOpen;
  const peopleDetail =
    notJoined > 0
      ? `${notJoined} not joined yet`
      : isHost && people.length === 1
        ? "Add people"
        : people.map((p) => p.name).join(", ");

  // Side by side, the host's boxes are narrow, and what they say has to be whole
  // whatever the phone's font: the second line gets the space under the arrow,
  // and the smallest phones go without the icon.
  const isNarrow = isHost && hasItems;

  let receiptDetail = "View photo";
  if (scan.step === "uploading" || scan.step === "processing") {
    receiptDetail = "Reading...";
  } else if (scan.step === "error") {
    receiptDetail = scan.uploadFailed ? "Didn't upload" : "Couldn't read it";
  } else if (isHost) {
    receiptDetail = hasPhoto ? "View or rescan" : "Tap to scan";
  }

  return (
    <div className="mb-3 flex gap-2" data-testid="folded-top">
      <button
        type="button"
        onClick={onPeopleTap}
        aria-expanded={peopleOpen}
        aria-controls={PEOPLE_PART_ID}
        aria-disabled={peopleHeld || undefined}
        data-focus-region="people"
        data-focus-target="people"
        className={buttonClass(peopleOpen)}
      >
        <Icon
          isNarrow={isNarrow}
          d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
        />
        <Lines
          title={people.length === 1 ? "1 person" : `${people.length} people`}
          detail={offersClaiming ? "Claim for others" : peopleDetail}
          arrow={isNarrow && <Arrow open={peopleOpen} />}
        />
        {!isNarrow && <Arrow open={peopleOpen} />}
      </button>
      {(isHost ? hasItems : hasPhoto) && (
        <button
          type="button"
          onClick={onReceiptTap}
          {...(isHost
            ? {
                "aria-expanded": receiptOpen,
                "aria-controls": RECEIPT_PART_ID,
                "aria-disabled": receiptHeld || undefined,
              }
            : { "aria-haspopup": "dialog" as const })}
          data-focus-region="receipt"
          data-focus-target="receipt"
          className={buttonClass(isHost && receiptOpen)}
        >
          <Icon
            isNarrow={isNarrow}
            d="M9 8h6m-6 4h6M5 3h14v18l-2.33-2-2.34 2L12 19l-2.33 2-2.34-2L5 21V3z"
          />
          <Lines
            title="Receipt"
            detail={receiptDetail}
            arrow={isNarrow && <Arrow open={receiptOpen} />}
          />
        </button>
      )}
    </div>
  );
}

function buttonClass(open: boolean) {
  return `flex-1 basis-0 min-w-0 min-h-[48px] px-2 min-[380px]:px-3 py-1.5 flex items-center gap-1.5 min-[380px]:gap-2 rounded-lg text-left transition-colors ${FOCUS_RING} ${
    open
      ? "bg-blue-100 text-blue-700"
      : "bg-gray-100 text-gray-700 hover:bg-gray-200"
  }`;
}

function Lines({
  title,
  detail,
  arrow,
}: {
  title: string;
  detail: string;
  // At the end of the first line
  arrow?: ReactNode;
}) {
  return (
    <span className="flex-1 min-w-0">
      <span className="flex items-center justify-between whitespace-nowrap text-sm leading-[18px] font-medium">
        {title}
        {arrow}
      </span>{" "}
      <span className="block truncate text-xs">{detail}</span>
    </span>
  );
}

function Icon({ d, isNarrow }: { d: string; isNarrow: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={`h-5 w-5 shrink-0 ${isNarrow ? "max-[349px]:hidden" : ""}`}
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  );
}

function Arrow({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className="h-4 w-4 shrink-0"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={open ? "M5 15l7-7 7 7" : "M19 9l-7 7-7-7"} />
    </svg>
  );
}
