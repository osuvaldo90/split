// Reports unexpected errors to the backend (errors:report), which records
// them and sends a phone alert.
//
// "Expected" errors are deliberate rejections the backend throws as
// ConvexError with a string message ("That name is already taken"). They are
// shown to the user and never reported. Everything else is a bug or outage.

import { ConvexError } from "convex/values";
import type { ConvexReactClient } from "convex/react";
import { api } from "../../convex/_generated/api";

// Per page load, so a render loop can't flood the backend.
const MAX_REPORTS_PER_PAGE = 10;

let client: ConvexReactClient | null = null;
let reportsSent = 0;
const sentSignatures = new Set<string>();
const reportedErrors = new WeakSet<object>();

/** True for deliberate rejections (validation, permissions, etc.). */
export function isExpectedError(error: unknown): boolean {
  return error instanceof ConvexError && typeof error.data === "string";
}

/**
 * The message to show the user: the backend's own text for expected errors,
 * otherwise the fallback (internal details aren't meant for users).
 */
export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError && typeof error.data === "string") {
    return error.data;
  }
  return fallback;
}

function describeError(error: unknown): { message: string; stack?: string } {
  // Unexpected query/mutation errors arrive as
  // ConvexError({ kind: "unexpected", message }); the server stack stays in
  // the Convex logs.
  if (
    error instanceof ConvexError &&
    typeof error.data === "object" &&
    error.data !== null &&
    "message" in error.data
  ) {
    const data = error.data as { message: string };
    return {
      message: `${String(data.message)}${requestIdSuffix(error.message)}`,
    };
  }
  if (error instanceof Error) {
    return { message: error.message || error.name, stack: error.stack };
  }
  return { message: String(error) };
}

// Keep the Convex request ID (for looking up logs) from the client message.
function requestIdSuffix(message: string): string {
  const id = message.match(/\[Request ID: [^\]]+\]/)?.[0];
  return id ? ` ${id}` : "";
}

// Action failures are recorded on the server, which marks them reported.
function alreadyReportedByServer(error: unknown): boolean {
  return (
    error instanceof ConvexError &&
    typeof error.data === "object" &&
    error.data !== null &&
    (error.data as { reported?: boolean }).reported === true
  );
}

export function reportError(
  error: unknown,
  context: { functionName?: string; componentStack?: string } = {},
): void {
  if (isExpectedError(error) || alreadyReportedByServer(error)) return;
  if (typeof error === "object" && error !== null) {
    if (reportedErrors.has(error)) return;
    reportedErrors.add(error);
  }

  const { message, stack } = describeError(error);
  const signature = `${context.functionName ?? ""}|${message}`;
  if (sentSignatures.has(signature)) return;
  sentSignatures.add(signature);

  console.error("Reporting error:", error);
  if (!client || reportsSent >= MAX_REPORTS_PER_PAGE) return;
  reportsSent++;

  const fullStack = [stack, context.componentStack].filter(Boolean).join("\n");
  client
    .mutation(api.errors.report, {
      source: "frontend",
      functionName: context.functionName,
      message: message.slice(0, 1000),
      stack: fullStack ? fullStack.slice(0, 4000) : undefined,
      url: window.location.pathname,
      userAgent: navigator.userAgent,
    })
    .catch(() => {
      // Never let reporting cause more errors.
    });
}

/** Call once at startup: catches errors nothing else handled. */
export function initErrorReporting(convex: ConvexReactClient): void {
  client = convex;
  window.addEventListener("error", (event) => {
    // "Script error." with no details comes from cross-origin scripts
    // (browser extensions, etc.), not from this app.
    if (!event.error && event.message === "Script error.") return;
    reportError(event.error ?? new Error(event.message));
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportError(event.reason);
  });
}
