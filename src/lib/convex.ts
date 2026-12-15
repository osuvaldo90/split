// Drop-in replacements for convex/react's useMutation and useAction that
// report unexpected failures (see errorReporting.ts) before rethrowing, so
// callers handle errors exactly as before. Import these instead of the
// convex/react versions.

import { useCallback } from "react";
import {
  useAction as useConvexAction,
  useMutation as useConvexMutation,
} from "convex/react";
import {
  getFunctionName,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { reportError } from "./errorReporting";

export { useQuery } from "convex/react";

type Call<F extends FunctionReference<"mutation" | "action">> = (
  ...args: FunctionArgs<F> extends Record<string, never>
    ? [args?: FunctionArgs<F>]
    : [args: FunctionArgs<F>]
) => Promise<FunctionReturnType<F>>;

function useReporting<F extends FunctionReference<"mutation" | "action">>(
  ref: F,
  call: (args?: FunctionArgs<F>) => Promise<FunctionReturnType<F>>,
): Call<F> {
  const functionName = getFunctionName(ref);
  return useCallback(
    async (args?: FunctionArgs<F>) => {
      try {
        return await call(args);
      } catch (error) {
        reportError(error, { functionName });
        throw error;
      }
    },
    [call, functionName],
  ) as Call<F>;
}

export function useMutation<F extends FunctionReference<"mutation">>(
  ref: F,
): Call<F> {
  const mutate = useConvexMutation(ref);
  return useReporting(
    ref,
    mutate as unknown as (
      args?: FunctionArgs<F>,
    ) => Promise<FunctionReturnType<F>>,
  );
}

export function useAction<F extends FunctionReference<"action">>(
  ref: F,
): Call<F> {
  const run = useConvexAction(ref);
  return useReporting(
    ref,
    run as unknown as (
      args?: FunctionArgs<F>,
    ) => Promise<FunctionReturnType<F>>,
  );
}
