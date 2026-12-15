// convex/functions.ts
// Drop-in replacements for query/mutation/action (and their internal
// variants) that make unexpected failures reportable.
//
// Convex redacts the message of any non-ConvexError thrown in production, so
// the browser would only see "Server Error". These wrappers catch anything
// that is not a ConvexError and rethrow it as
//   ConvexError({ kind: "unexpected", message, stack })
// so the client can report it to errors:report with useful details.
// Expected rejections (validation, permissions, "name taken") are thrown as
// ConvexError by the handlers and pass through untouched.
//
// Rethrowing still aborts the function, so a failing mutation's writes are
// rolled back exactly as before.
//
// Always import query/mutation/action from this file, not _generated/server.

import {
  query as rawQuery,
  mutation as rawMutation,
  action as rawAction,
  internalQuery as rawInternalQuery,
  internalMutation as rawInternalMutation,
  internalAction as rawInternalAction,
} from "./_generated/server";
import { ConvexError } from "convex/values";

export const MAX_ERROR_MESSAGE_LENGTH = 1000;
export const MAX_ERROR_STACK_LENGTH = 4000;

export type UnexpectedErrorData = {
  kind: "unexpected";
  message: string;
  stack?: string;
};

/** Convert a non-ConvexError into a ConvexError the client can read. */
export function toUnexpectedConvexError(
  error: unknown,
): ConvexError<UnexpectedErrorData> {
  const message =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  const stack = error instanceof Error ? error.stack : undefined;
  const data: UnexpectedErrorData = {
    kind: "unexpected",
    message: message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
  };
  if (stack) data.stack = stack.slice(0, MAX_ERROR_STACK_LENGTH);
  return new ConvexError(data);
}

type Handler = (ctx: unknown, ...args: unknown[]) => unknown;

function wrapHandler(handler: Handler): Handler {
  return async (ctx, ...args) => {
    try {
      return await handler(ctx, ...args);
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      throw toUnexpectedConvexError(error);
    }
  };
}

// A function definition is either a bare handler or { args, returns, handler }.
function wrapDefinition(definition: unknown): unknown {
  if (typeof definition === "function") {
    return wrapHandler(definition as Handler);
  }
  const def = definition as { handler: Handler };
  return { ...def, handler: wrapHandler(def.handler) };
}

function wrapBuilder<B>(builder: B): B {
  return ((definition: unknown) =>
    (builder as (d: unknown) => unknown)(wrapDefinition(definition))) as B;
}

export const query = wrapBuilder(rawQuery);
export const mutation = wrapBuilder(rawMutation);
export const action = wrapBuilder(rawAction);
export const internalQuery = wrapBuilder(rawInternalQuery);
export const internalMutation = wrapBuilder(rawInternalMutation);
export const internalAction = wrapBuilder(rawInternalAction);
