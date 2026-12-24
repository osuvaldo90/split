import { useEffect, useState, useRef } from "react";
import { useAction, useMutation } from "../lib/convex";
import { getErrorMessage, reportError } from "../lib/errorReporting";
import {
  loadTurnstile,
  PhotoCheckError,
  runPhotoCheck,
} from "../lib/turnstile";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";

interface ReceiptCaptureProps {
  sessionId: Id<"sessions">;
  participantId: Id<"participants">;
  onUpload: (storageId: Id<"_storage">) => void;
  disabled?: boolean;
}

type UploadState =
  | { step: "idle" }
  | { step: "checking"; interactive: boolean }
  | { step: "uploading" }
  | { step: "error"; message: string; file: File };

export default function ReceiptCapture({
  sessionId,
  participantId,
  onUpload,
  disabled = false,
}: ReceiptCaptureProps) {
  const [state, setState] = useState<UploadState>({ step: "idle" });
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const checkRef = useRef<HTMLDivElement>(null);
  const checkAbortRef = useRef<AbortController | null>(null);

  const startUpload = useAction(api.receipts.startUpload);
  const saveReceiptImage = useMutation(api.receipts.saveReceiptImage);

  useEffect(() => {
    // Get the check ready ahead of time. If that fails, choosing a photo
    // tries again and shows a message if it still can't load.
    loadTurnstile().catch(() => {});
    return () => checkAbortRef.current?.abort();
  }, []);

  async function handleFileSelect(file: File) {
    const abort = new AbortController();
    checkAbortRef.current = abort;
    setState({ step: "checking", interactive: false });
    try {
      // Step 1: Quick check, a new one for every photo and every try
      const token = await runPhotoCheck(checkRef.current!, {
        signal: abort.signal,
        onInteractive: (interactive) =>
          setState({ step: "checking", interactive }),
      });

      // Step 2: The backend confirms the check and returns an upload URL
      const { uploadUrl, passId } = await startUpload({
        sessionId,
        participantId,
        token,
      });

      // Step 3: POST file to the upload URL
      setState({ step: "uploading" });
      const result = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      });

      if (!result.ok) {
        throw new Error(`Upload failed: ${result.statusText}`);
      }

      const { storageId } = await result.json();

      // Step 4: Save the photo to the session
      await saveReceiptImage({ sessionId, participantId, storageId, passId });

      setState({ step: "idle" });
      // Notify parent component
      onUpload(storageId);
    } catch (error) {
      const checkFailed = error instanceof PhotoCheckError;
      if (!checkFailed) reportError(error);
      setState({
        step: "error",
        file,
        message: checkFailed
          ? error.message
          : getErrorMessage(
              error,
              "Something went wrong while uploading. Try again, or add your items by hand below.",
            ),
      });
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset, so choosing the same photo again also counts as a change
    e.target.value = "";
    if (file) {
      handleFileSelect(file);
    }
  }

  const isBusy = state.step === "checking" || state.step === "uploading";
  const isDisabled = disabled || isBusy;
  const busyLabel = state.step === "checking" ? "Checking..." : "Uploading...";

  return (
    <div className="flex flex-col gap-2">
      {/* The photo wasn't uploaded: items can still be added by hand below */}
      {state.step === "error" && (
        <div
          role="alert"
          data-testid="photo-upload-error"
          className="p-4 text-center bg-red-50 border border-red-100 rounded-lg"
        >
          <p className="font-medium text-red-600">Your photo wasn't uploaded</p>
          <p className="text-sm text-gray-600 mt-1">{state.message}</p>
          <button
            onClick={() => handleFileSelect(state.file)}
            disabled={disabled}
            className="mt-3 min-h-[44px] px-4 py-2 bg-blue-500 text-white font-medium rounded-lg disabled:opacity-50 disabled:cursor-not-allowed hover:bg-blue-600 transition-colors"
          >
            Try Again
          </button>
        </div>
      )}

      {/* Only for the few people the check asks to do something */}
      {state.step === "checking" && state.interactive && (
        <p role="status" className="text-sm text-center text-gray-600">
          Complete the quick check below to upload your photo.
        </p>
      )}
      {/* Cloudflare's check renders in here, usually with nothing to see */}
      <div ref={checkRef} data-testid="photo-check" className="empty:hidden" />

      {/* Camera input - uses capture="environment" to open camera directly on Android */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileChange}
        className="hidden"
        disabled={isDisabled}
      />

      {/* Gallery input - no capture attribute, opens file picker/gallery */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        onChange={handleFileChange}
        className="hidden"
        disabled={isDisabled}
      />

      {/* Two buttons for explicit camera vs gallery choice - works on all platforms */}
      <div className="flex gap-2">
        <button
          onClick={() => cameraInputRef.current?.click()}
          disabled={isDisabled}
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
          {isBusy ? busyLabel : "Take Photo"}
        </button>
        <button
          onClick={() => galleryInputRef.current?.click()}
          disabled={isDisabled}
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
          {isBusy ? busyLabel : "Choose Image"}
        </button>
      </div>
    </div>
  );
}
