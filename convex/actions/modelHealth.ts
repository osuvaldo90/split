"use node";

// Daily check that receipt scanning can work: the model still exists and the
// API key is accepted. Uses the models endpoint, which costs nothing (no
// tokens are generated). It cannot detect an account that is out of credit;
// that surfaces as a failed scan instead.
//
// Run it by hand: npx convex run actions/modelHealth:check

import { v } from "convex/values";
import Anthropic from "@anthropic-ai/sdk";
import { internalAction } from "../functions";
import { internal } from "../_generated/api";
import { RECEIPT_MODEL } from "../model";

// Outages and rate limits often clear up; only alert if still failing later.
const TRANSIENT_RETRY_DELAY_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 2;

export const check = internalAction({
  args: { attempt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const attempt = args.attempt ?? 1;
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    try {
      await anthropic.models.retrieve(RECEIPT_MODEL);
      return { ok: true };
    } catch (error) {
      const status =
        error instanceof Anthropic.APIError ? error.status : undefined;
      const detail = error instanceof Error ? error.message : String(error);
      // No status means the request never got an answer (network failure).
      const transient = status === undefined || status === 429 || status >= 500;

      if (transient && attempt < MAX_ATTEMPTS) {
        console.warn(`Model check failed (${detail}); retrying in 1 hour`);
        await ctx.scheduler.runAfter(
          TRANSIENT_RETRY_DELAY_MS,
          internal.actions.modelHealth.check,
          { attempt: attempt + 1 },
        );
        return { ok: false, retrying: true };
      }

      let message: string;
      if (status === 404) {
        message = `Model ${RECEIPT_MODEL} not found; receipt scanning is down. It was probably retired: update RECEIPT_MODEL in convex/model.ts.`;
      } else if (status === 401 || status === 403) {
        message = `Anthropic API key rejected (HTTP ${status}); receipt scanning is down. Check ANTHROPIC_API_KEY.`;
      } else {
        message = `Anthropic API unreachable for over an hour: ${detail}`;
      }

      await ctx.runMutation(internal.errors.record, {
        source: "healthcheck",
        functionName: "receipt model check",
        message: `${message}\n\nAPI response: ${detail}`.slice(0, 1000),
        priority: "high",
      });
      return { ok: false, retrying: false };
    }
  },
});
