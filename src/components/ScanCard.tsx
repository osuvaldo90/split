import { useState } from "react";
import {
  CameraIcon,
  PictureIcon,
  type PhotoSource,
} from "../components/ReceiptCapture";
import { splitScanError, type ReceiptScanState } from "../lib/useReceiptScan";
import { FOCUS_RING } from "../lib/styles";

interface ScanCardProps {
  scan: ReceiptScanState;
  hasPhoto: boolean;
  // Must open the picker right away: phones only allow it during a tap
  onPick: (source: PhotoSource) => void;
  onViewPhoto: () => void;
  onDismissLimit: () => void;
}

// The host's receipt scan on a bill without items, where the items will go.
// Items.tsx announces its messages to screen readers.
export default function ScanCard({
  scan,
  hasPhoto,
  onPick,
  onViewPhoto,
  onDismissLimit,
}: ScanCardProps) {
  // A scan saves its photo before reading it. The link waits until the scan is
  // over, so the card doesn't grow in the middle of it.
  const [showLink, setShowLink] = useState(hasPhoto);
  const isOver = scan.step === "idle" || scan.step === "error";
  if (isOver && showLink !== hasPhoto) setShowLink(hasPhoto);

  const isUploading = scan.step === "uploading";
  // Reading and the limit cover the text and buttons, which stay underneath,
  // unseen, to keep the card's height
  const isCovered = scan.step === "processing" || scan.step === "limit";
  const isOff = isUploading || isCovered;
  const error = scan.step === "error" ? splitScanError(scan.message) : null;

  return (
    <div
      role="group"
      aria-label="Scan the receipt"
      data-testid="scan-card"
      // While the buttons are off, the card itself holds keyboard focus
      tabIndex={isOff ? -1 : undefined}
      data-focus-region="scan"
      data-focus-target="scan-card"
      className={`mb-1 p-4 grid grid-cols-1 text-center bg-blue-50 border border-blue-100 rounded-lg ${FOCUS_RING}`}
    >
      <div
        className={`col-start-1 row-start-1 min-w-0 ${isCovered ? "invisible" : ""}`}
      >
        {error ? (
          <ScanText {...error} isError />
        ) : (
          <ScanText
            title="Scan the receipt"
            hint="Take a photo and split fills in the items."
          />
        )}
        <button
          type="button"
          onClick={() => onPick("camera")}
          data-focus-target="take-photo"
          disabled={isOff}
          className={`mt-3 w-full min-h-[44px] py-3 px-4 flex items-center justify-center gap-2 bg-blue-600 text-white font-medium rounded-lg transition-colors hover:bg-blue-700 active:bg-blue-800 disabled:opacity-50 disabled:pointer-events-none ${FOCUS_RING}`}
        >
          <CameraIcon />
          {isUploading ? "Uploading..." : "Take Photo"}
        </button>
        <button
          type="button"
          onClick={() => onPick("gallery")}
          disabled={isOff}
          className={`mt-2 w-full min-h-[44px] py-3 px-4 flex items-center justify-center gap-2 bg-white border border-gray-300 text-gray-700 font-medium rounded-lg transition-colors hover:bg-gray-50 active:bg-gray-100 disabled:opacity-50 disabled:pointer-events-none ${FOCUS_RING}`}
        >
          <PictureIcon />
          {isUploading ? "Uploading..." : "Choose Image"}
        </button>
        {showLink && (
          <button
            type="button"
            onClick={onViewPhoto}
            data-focus-target="view-receipt"
            disabled={isCovered}
            className={`mt-1 -mb-2 min-h-[44px] px-4 text-sm text-blue-700 underline rounded-lg hover:text-blue-800 ${FOCUS_RING}`}
          >
            View the last photo
          </button>
        )}
      </div>

      {scan.step === "processing" && (
        <div className="col-start-1 row-start-1 min-w-0 self-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500 mx-auto"></div>
          <p className="mt-3 text-gray-600">Analyzing receipt...</p>
          <p className="text-sm text-gray-500 mt-1">Extracting items with AI</p>
        </div>
      )}

      {/* Scan limit reached: items can still be added by hand below */}
      {scan.step === "limit" && (
        <div
          data-testid="scan-limit-notice"
          className="col-start-1 row-start-1 min-w-0 self-center"
        >
          <p className="text-lg font-medium text-gray-900">{scan.title}</p>
          <p className="text-sm text-gray-600 mt-1">{scan.hint}</p>
          <button
            type="button"
            onClick={onDismissLimit}
            className={`mt-3 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 font-medium rounded-lg hover:bg-gray-50 transition-colors ${FOCUS_RING}`}
          >
            Got it
          </button>
        </div>
      )}
    </div>
  );
}

/** The text above the photo buttons. Errors look the same in the Receipt part. */
export function ScanText({
  title,
  hint,
  isError = false,
}: {
  title: string;
  hint: string;
  isError?: boolean;
}) {
  return (
    <>
      <p
        className={`text-lg font-medium break-words ${isError ? "text-red-700" : "text-gray-900"}`}
      >
        {title}
      </p>
      <p className="mt-1 text-sm text-gray-600 break-words whitespace-pre-line">
        {hint}
      </p>
    </>
  );
}
