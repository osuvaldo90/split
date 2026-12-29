// convex/functions.ts
// Drop-in replacements for query/mutation/action (and their internal
// variants) that make unexpected failures reportable.
//
// Convex redacts the message of any non-ConvexError thrown in production, so
// the browser would only see "Server Error". These wrappers catch anything
// that is not a ConvexError and:
//  - queries and mutations: rethrow it as
//      ConvexError({ kind: "unexpected", message })
//    so the browser can report it to errors:report. A failing mutation can't
//    record the error itself (its writes, including any record, roll back).
//    Anyone with a session code can read this, so the message is scrubbed of
//    document IDs and quoted values and has no stack. Full details stay in
//    the Convex logs (console.error below).
//  - actions: record it on the server (errors:record) with the full message
//    and stack, then rethrow ConvexError({ kind: "unexpected", reported: true })
//    with no details, since action errors often carry upstream API text.
// Expected rejections (validation, permissions, "name taken") are thrown as
// ConvexError by the handlers and pass through untouched.
//
// Rethrowing still aborts the function, so a failing mutation's writes are
// rolled back exactly as before.
//
// Always import query/mutation/action from this file, not _generated/server.
// Exception: alerts.ts uses the raw internalAction so a failing alert can't
// record an error that sends another alert.

import {
  query as rawQuery,
  mutation as rawMutation,
  action as rawAction,
  internalQuery as rawInternalQuery,
  internalMutation as rawInternalMutation,
  internalAction as rawInternalAction,
  type ActionCtx,
} from "./_generated/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";

export const MAX_ERROR_MESSAGE_LENGTH = 1000;
export const MAX_ERROR_STACK_LENGTH = 4000;

export type UnexpectedErrorData = {
  kind: "unexpected";
  message: string;
  reported?: boolean;
};

/** Remove data values from an error message before a browser sees it. */
export function scrubErrorMessage(message: string): string {
  return message
    .replace(/\b[a-z0-9]{32}\b/g, "<id>") // Convex document IDs
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "<value>"); // Quoted values
}

/** Convert a non-ConvexError into a ConvexError the client can read. */
export function toUnexpectedConvexError(
  error: unknown,
): ConvexError<UnexpectedErrorData> {
  const name = error instanceof Error ? error.name : "Error";
  const message =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  return new ConvexError({
    kind: "unexpected",
    message: `${name}: ${scrubErrorMessage(message)}`.slice(
      0,
      MAX_ERROR_MESSAGE_LENGTH,
    ),
  });
}

/** The convex/ module a stack trace points at, e.g. "actions/parseReceipt". */
export function moduleFromStack(stack: string | undefined): string | undefined {
  for (const match of (stack ?? "").matchAll(/convex\/([\w/]+)\.[jt]s/g)) {
    if (match[1] !== "functions" && !match[1].startsWith("_generated")) {
      return match[1];
    }
  }
  return undefined;
}

type Handler = (ctx: unknown, ...args: unknown[]) => unknown;

function wrapHandler(handler: Handler): Handler {
  return async (ctx, ...args) => {
    try {
      return await handler(ctx, ...args);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      console.error(error); // Full details, including the stack, in the logs
      throw toUnexpectedConvexError(error);
    }
  };
}

/**
 * Record an action's failure (errors:record), or alert directly if recording
 * fails. Set clientTriggered when a caller could cause it, so it counts against
 * the budget callers can use up (see errors.ts), not the backend-only one.
 * Never throws.
 */
export async function recordActionError(
  ctx: ActionCtx,
  error: unknown,
  clientTriggered: boolean,
  functionName?: string, // Taken from the stack if left out
): Promise<void> {
  console.error(error);
  const stack = error instanceof Error ? error.stack : undefined;
  const source = functionName ?? moduleFromStack(stack);
  const message = (
    error instanceof Error ? error.message : String(error)
  ).slice(0, MAX_ERROR_MESSAGE_LENGTH);
  try {
    await ctx.runMutation(internal.errors.record, {
      source: "backend",
      functionName: source,
      message,
      stack: stack?.slice(0, MAX_ERROR_STACK_LENGTH),
      clientTriggered,
    });
  } catch (recordError) {
    // Recording itself is broken: alert directly so this isn't silent.
    console.error("Could not record error:", recordError);
    try {
      await ctx.scheduler.runAfter(0, internal.alerts.send, {
        title: `Error in ${source ?? "an action"} (and recording it failed)`,
        body: [
          message,
          "",
          `Recording failed with: ${recordError instanceof Error ? recordError.message : String(recordError)}`.slice(
            0,
            MAX_ERROR_MESSAGE_LENGTH,
          ),
        ].join("\n"),
        priority: "high",
      });
    } catch (alertError) {
      console.error("Could not send alert either:", alertError);
    }
  }
}

/** What the browser gets for an action's failure that is already recorded. */
export function reportedActionError(): ConvexError<UnexpectedErrorData> {
  return new ConvexError({
    kind: "unexpected",
    message: "Internal error",
    reported: true,
  });
}

// Public actions pass clientTriggered.
const wrapActionHandler =
  (clientTriggered: boolean) =>
  (handler: Handler): Handler =>
  async (ctx, ...args) => {
    try {
      return await handler(ctx, ...args);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      await recordActionError(ctx as ActionCtx, error, clientTriggered);
      throw reportedActionError();
    }
  };

// A function definition is either a bare handler or { args, returns, handler }.
function wrapDefinition(
  definition: unknown,
  wrap: (handler: Handler) => Handler,
): unknown {
  if (typeof definition === "function") {
    return wrap(definition as Handler);
  }
  const def = definition as { handler: Handler };
  return { ...def, handler: wrap(def.handler) };
}

function wrapBuilder<B>(builder: B, wrap = wrapHandler): B {
  return ((definition: unknown) =>
    (builder as (d: unknown) => unknown)(
      wrapDefinition(definition, wrap),
    )) as B;
}

export const query = wrapBuilder(rawQuery);
export const mutation = wrapBuilder(rawMutation);
export const action = wrapBuilder(rawAction, wrapActionHandler(true));
export const internalQuery = wrapBuilder(rawInternalQuery);
export const internalMutation = wrapBuilder(rawInternalMutation);
export const internalAction = wrapBuilder(
  rawInternalAction,
  wrapActionHandler(false),
);
