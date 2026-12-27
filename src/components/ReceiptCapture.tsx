import { useState } from "react";
import { FOCUS_RING } from "../lib/styles";

export type PhotoSource = "camera" | "gallery";

interface ReceiptCaptureProps {
  // Items a new receipt would replace. With any, it asks first.
  itemCount: number;
  isUploading: boolean;
  // Must open the picker right away: phones only allow it during a tap
  onPick: (source: PhotoSource) => void;
}

// The photo buttons. The file inputs are in Items.tsx, because these buttons
// can go away while the picker is open.
export default function ReceiptCapture({
  itemCount,
  isUploading,
  onPick,
}: ReceiptCaptureProps) {
  // The picker to open once the host agrees to replace the items
  const [asking, setAsking] = useState<PhotoSource | null>(null);
  if (asking && itemCount === 0) setAsking(null);

  function handleTap(source: PhotoSource) {
    if (itemCount > 0) setAsking(source);
    else onPick(source);
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Two buttons for explicit camera vs gallery choice - works on all platforms */}
      <div className="flex gap-2">
        <button
          onClick={() => handleTap("camera")}
          data-focus-target="take-photo"
          disabled={isUploading}
          className="flex-1 bg-blue-500 text-white font-medium py-3 px-4 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-blue-600 transition-colors flex items-center justify-center gap-2"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-5 w-5"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M4 5a2 2 0 00-2 2v8a2 2 0 002 2h12a2 2 0 002-2V7a2 2 0 00-2-2h-1.586a1 1 0 01-.707-.293l-1.121-1.121A2 2 0 0011.172 3H8.828a2 2 0 00-1.414.586L6.293 4.707A1 1 0 015.586 5H4zm6 9a3 3 0 100-6 3 3 0 000 6z"
              clipRule="evenodd"
            />
          </svg>
          {isUploading ? "Uploading..." : "Take Photo"}
        </button>
        <button
          onClick={() => handleTap("gallery")}
          disabled={isUploading}
          className="flex-1 bg-gray-100 text-gray-700 font-medium py-3 px-4 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-gray-200 transition-colors flex items-center justify-center gap-2"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="h-5 w-5"
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M4 3a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V5a2 2 0 00-2-2H4zm12 12H4l4-8 3 6 2-4 3 6z"
              clipRule="evenodd"
            />
          </svg>
          {isUploading ? "Uploading..." : "Choose Image"}
        </button>
      </div>

      {asking && (
        <div
          data-testid="replace-question"
          className="p-3 bg-red-50 border border-red-200 rounded-lg space-y-2"
        >
          <p role="alert" className="text-sm text-gray-800">
            {itemCount === 1
              ? "Replace this item with the new receipt?"
              : `Replace all ${itemCount} items with the new receipt?`}{" "}
            Everyone's claims will be cleared.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAsking(null)}
              className={`min-h-[44px] px-4 py-2 text-sm text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors ${FOCUS_RING}`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(null);
                onPick(asking);
              }}
              className={`min-h-[44px] px-4 py-2 text-sm font-medium text-white bg-red-500 rounded-lg hover:bg-red-600 active:bg-red-700 transition-colors ${FOCUS_RING}`}
            >
              Replace
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
