import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useQueries, type RequestForQueries } from "convex/react";
import { useAction, useMutation } from "./convex";
import {
  getErrorMessage,
  isExpectedError,
  reportError,
} from "./errorReporting";
import { PhotoCheckError, runPhotoCheck } from "./turnstile";
import { api } from "../../convex/_generated/api";
import type { CurrentScan, ScanFailure } from "../../convex/receiptScans";
import { Id } from "../../convex/_generated/dataModel";

// Receipt processing state machine
export type ReceiptScanState =
  | { step: "idle" }
  | { step: "uploading" }
  | { step: "processing" }
  // uploadFailed: the photo never got to the server
  | { step: "error"; message: string; uploadFailed?: boolean }
  | { step: "limit"; title: string; hint: string };

// Map rejection reasons to user-friendly error messages
const REJECTION_MESSAGES: Record<
  Extract<ScanFailure, { kind: "rejected" }>["reason"],
  { title: string; hint: string }
> = {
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
const LIMIT_MESSAGES: Record<
  Extract<ScanFailure, { kind: "limit" }>["reason"],
  { title: string; hint: string }
> = {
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

const UPLOAD_FAILED_MESSAGE =
  "The photo didn't upload\n\nCheck your connection and try again.";

const IDLE: ReceiptScanState = { step: "idle" };

/** What the host sees for a scan that failed. */
function failedState(failure: ScanFailure): ReceiptScanState {
  switch (failure.kind) {
    case "limit":
      return { step: "limit", ...LIMIT_MESSAGES[failure.reason] };
    case "rejected": {
      const { title, hint } = REJECTION_MESSAGES[failure.reason];
      return { step: "error", message: `${title}\n\n${hint}` };
    }
    case "unreadable": {
      const raw = failure.raw ? `\n\nRaw response: ${failure.raw}` : "";
      return { step: "error", message: `OCR failed: ${failure.error}.${raw}` };
    }
    case "refused":
      return { step: "error", message: failure.message };
    case "unexpected":
      return {
        step: "error",
        message:
          "Something went wrong while scanning the receipt. Please try again.",
      };
  }
}

/** What only this page knows: the part of a scan before the server has it. */
type LocalState =
  | { step: "uploading" }
  // Shown until the bill has another scan than it had then
  | { step: "failed"; state: ReceiptScanState; scanId: string | null };

export interface ReceiptScan {
  state: ReceiptScanState;
  /** The host's page doesn't know yet if a scan is running or failed. */
  isLoading: boolean;
  /**
   * Uploads the photo and has the server scan it. From then on, the scan goes
   * on without this page.
   */
  start: (file: File) => Promise<void>;
  /**
   * Closes an error or a limit notice for good, also in the host's other tabs.
   * With an upload's error, also an older scan's that it took the place of.
   */
  dismiss: () => void;
  photoCheck: PhotoCheckBox;
}

/** Where the check before an upload goes (components/PhotoCheck.tsx). */
export interface PhotoCheckBox {
  /** For the element that Cloudflare puts its check in */
  containerRef: (el: HTMLElement | null) => (() => void) | undefined;
  /** The check has something for the host to do. */
  needsHost: boolean;
}

/**
 * The host's receipt scan: uploads the photo, then shows how the server's scan
 * is doing (convex/receiptScans.ts), which also saves what it finds. Used by
 * Session.tsx, which stays mounted across tabs, so leaving the Items tab doesn't
 * lose an upload or its message.
 */
export function useReceiptScan(
  sessionId: Id<"sessions"> | undefined,
  participantId: Id<"participants"> | null,
  isHost: boolean,
): ReceiptScan {
  const { scan, siteKey, isLoading } = useCurrentScan(
    sessionId,
    isHost ? participantId : null,
  );
  const scanId = scan?.scanId ?? null;
  // By bill, for an upload that is over long after it was started
  const latestScanIds = useRef<Record<string, string | null>>({});
  useLayoutEffect(() => {
    if (sessionId && !isLoading) latestScanIds.current[sessionId] = scanId;
  }, [sessionId, isLoading, scanId]);

  // By bill, so one bill's upload never shows on another
  const [locals, setLocals] = useState<Record<string, LocalState | undefined>>(
    {},
  );
  const uploading = useRef(new Set<string>());
  // Closed here already, before the server knows
  const [dismissedScanId, setDismissedScanId] = useState<string | null>(null);

  const generateUploadUrl = useMutation(api.receipts.generateUploadUrl);
  const startUpload = useAction(api.receipts.startUpload);
  const startScan = useMutation(api.receiptScans.start);
  const dismissScan = useMutation(api.receiptScans.dismiss);

  const [checkNeedsHost, setCheckNeedsHost] = useState(false);
  const checkContainer = useRef<HTMLElement | null>(null);
  const checkAbort = useRef<AbortController | null>(null);
  const checkContainerRef = useCallback((el: HTMLElement | null) => {
    checkContainer.current = el;
    if (!el) return;
    return () => {
      // The check goes with its container, so it would never end
      checkContainer.current = null;
      checkAbort.current?.abort();
    };
  }, []);

  function setLocal(id: Id<"sessions">, local: LocalState | undefined) {
    setLocals((prev) => ({ ...prev, [id]: local }));
  }

  function getState(): ReceiptScanState {
    const local = sessionId && locals[sessionId];
    if (local?.step === "uploading") return local;
    if (local?.step === "failed" && local.scanId === scanId) return local.state;
    if (scan?.status === "running") return { step: "processing" };
    if (scan?.status === "failed" && scan.scanId !== dismissedScanId) {
      return failedState(scan.failure);
    }
    return IDLE;
  }
  const state = getState();

  async function start(file: File): Promise<void> {
    if (
      !sessionId ||
      !participantId ||
      state.step === "processing" ||
      uploading.current.has(sessionId)
    ) {
      return;
    }
    uploading.current.add(sessionId);
    setLocal(sessionId, { step: "uploading" });
    let isUploaded = false;
    try {
      const { uploadUrl, passId } = await getUploadUrl({
        sessionId,
        participantId,
      });
      const storageId = await upload(uploadUrl, file);
      isUploaded = true;
      // Once this has gone through, the page knows about the scan
      await startScan({ sessionId, participantId, storageId, passId });
      setLocal(sessionId, undefined);
    } catch (error) {
      const isCheckError = error instanceof PhotoCheckError;
      if (!isCheckError) reportError(error);
      setLocal(sessionId, {
        step: "failed",
        state: {
          step: "error",
          message: isCheckError
            ? error.message
            : getErrorMessage(error, UPLOAD_FAILED_MESSAGE),
          uploadFailed: !isUploaded || !isExpectedError(error),
        },
        scanId: latestScanIds.current[sessionId] ?? null,
      });
    } finally {
      uploading.current.delete(sessionId);
    }
  }

  /** Where to upload a photo to. While the check is on, it comes first. */
  async function getUploadUrl(host: {
    sessionId: Id<"sessions">;
    participantId: Id<"participants">;
  }): Promise<{ uploadUrl: string; passId?: Id<"uploadPasses"> }> {
    if (!siteKey) return { uploadUrl: await generateUploadUrl() };
    const abort = new AbortController();
    checkAbort.current = abort;
    const token = await runPhotoCheck(checkContainer.current, {
      siteKey,
      signal: abort.signal,
      onInteractive: setCheckNeedsHost,
    });
    return await startUpload({ ...host, token });
  }

  async function upload(
    uploadUrl: string,
    file: File,
  ): Promise<Id<"_storage">> {
    const result = await fetch(uploadUrl, {
      method: "POST",
      headers: { "Content-Type": file.type },
      body: file,
    });
    if (!result.ok) {
      throw new Error(`Upload failed: ${result.status} ${result.statusText}`);
    }
    const { storageId } = await result.json();
    if (typeof storageId !== "string") {
      throw new Error("Upload failed: the reply has no storage ID");
    }
    return storageId as Id<"_storage">;
  }

  function dismiss() {
    if (!sessionId || !participantId) return;
    setLocal(sessionId, undefined);
    // Also when a failed upload's message has taken the place of this one
    if (scan?.status === "failed") {
      setDismissedScanId(scan.scanId);
      dismissScan({ sessionId, participantId, scanId: scan.scanId }).catch(
        () => {
          // Reported by useMutation. It's closed on this page either way.
        },
      );
    }
  }

  return {
    state,
    isLoading,
    start,
    dismiss,
    photoCheck: {
      containerRef: checkContainerRef,
      needsHost: checkNeedsHost,
    },
  };
}

/**
 * The bill's current scan on the server, and the site key for the check before
 * an upload (null while it's off). Null if there is none, for a guest
 * (pass no participantId), and if it can't be loaded: useQuery would throw then,
 * for example while the backend is still a version without this query, and take
 * the whole bill down.
 */
function useCurrentScan(
  sessionId: Id<"sessions"> | undefined,
  participantId: Id<"participants"> | null,
): {
  scan: CurrentScan | null;
  siteKey: string | null;
  isLoading: boolean;
} {
  const isSkipped = !sessionId || !participantId;
  const queries = useMemo(
    (): RequestForQueries =>
      sessionId && participantId
        ? {
            scan: {
              query: api.receiptScans.current,
              args: { sessionId, participantId },
            },
            siteKey: { query: api.receipts.photoCheck, args: {} },
          }
        : {},
    [sessionId, participantId],
  );
  const results = useQueries(queries);
  const result: CurrentScan | null | undefined | Error = results.scan;
  const siteKey: string | null | undefined | Error = results.siteKey;

  const error = result instanceof Error ? result : null;
  useEffect(() => {
    if (error) reportError(error, { functionName: "receiptScans:current" });
  }, [error]);
  const siteKeyError = siteKey instanceof Error ? siteKey : null;
  useEffect(() => {
    if (siteKeyError) {
      reportError(siteKeyError, { functionName: "receipts:photoCheck" });
    }
  }, [siteKeyError]);

  const scan = result instanceof Error ? null : (result ?? null);

  // A limit's notice is only about its day
  const shownUntil = scan?.status === "failed" ? scan.shownUntil : null;
  const [, renderAgain] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (shownUntil === null) return;
    const wait = shownUntil - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(renderAgain, wait + 100);
    return () => clearTimeout(timer);
  }, [shownUntil]);

  return {
    scan:
      scan && shownUntil !== null && shownUntil <= Date.now()
        ? { scanId: scan.scanId, status: "dismissed" }
        : scan,
    siteKey: siteKey instanceof Error ? null : (siteKey ?? null),
    isLoading: !isSkipped && (result === undefined || siteKey === undefined),
  };
}
