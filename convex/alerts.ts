// convex/alerts.ts
// Sends phone notifications through ntfy (https://ntfy.sh).
//
// The topic name works like a password: anyone who knows it can read and
// send alerts. It lives in the NTFY_ALERT_TOPIC environment variable, set per
// deployment (prod and preview use different topics). With no topic set (e.g.
// a dev deployment) errors are still recorded, just not pushed.

import { v } from "convex/values";
// Raw builder on purpose (see functions.ts): a failing alert must not record
// an error that schedules another alert.
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { alertPriority } from "./schema";

const NTFY_SERVER = "https://ntfy.sh";
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60 * 1000;

const TAGS = {
  low: "information_source",
  default: "warning",
  high: "rotating_light",
};

// HTTP headers must be Latin-1; keep titles plain ASCII.
function asciiHeader(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, "?").slice(0, 200);
}

export const send = internalAction({
  args: {
    title: v.string(),
    body: v.string(),
    priority: alertPriority,
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const topic = process.env.NTFY_ALERT_TOPIC;
    if (!topic) {
      console.warn(
        `NTFY_ALERT_TOPIC is not set; alert not sent: ${args.title}`,
      );
      return { sent: false };
    }

    const attempt = args.attempt ?? 1;
    let failure: string | undefined;
    try {
      const response = await fetch(
        `${NTFY_SERVER}/${encodeURIComponent(topic)}`,
        {
          method: "POST",
          headers: {
            Title: asciiHeader(`Split: ${args.title}`),
            Priority: args.priority,
            Tags: TAGS[args.priority],
          },
          body: args.body,
        },
      );
      if (!response.ok) failure = `ntfy returned HTTP ${response.status}`;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }

    if (!failure) return { sent: true };

    // Can't alert about the alerting being broken, so log and retry.
    console.error(`Alert not delivered (attempt ${attempt}): ${failure}`);
    if (attempt < MAX_ATTEMPTS) {
      await ctx.scheduler.runAfter(RETRY_DELAY_MS, internal.alerts.send, {
        ...args,
        attempt: attempt + 1,
      });
      return { sent: false };
    }
    throw new Error(
      `Alert not delivered after ${MAX_ATTEMPTS} attempts: ${failure}`,
    );
  },
});
