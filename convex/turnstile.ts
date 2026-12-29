// convex/turnstile.ts
// Each receipt photo gets a quick Cloudflare Turnstile check before it is
// uploaded. The browser runs the check and gets a token; this file asks
// Cloudflare whether that token is good. Anything but a clear yes is a no.
//
// The check is on when the deployment has both TURNSTILE_SITE_KEY and
// TURNSTILE_SECRET_KEY. The page asks for the site key (receipts:photoCheck),
// so turning the check on or off needs no new build of the site. Cloudflare's
// published test keys
// (https://developers.cloudflare.com/turnstile/troubleshooting/testing/) work
// only on a local backend.

import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { isLocalDeploymentUrl } from "./e2eReceipt";
import { TURNSTILE_ACTION } from "./validation";

const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 10_000;
/** The longest token Cloudflare issues. */
const MAX_TOKEN_LENGTH = 2048;

/** The site's addresses. Add new ones here and to the Turnstile widget. */
export const ALLOWED_HOSTNAMES = [
  "splitsnax.com",
  "www.splitsnax.com",
  "split.osvi.dev",
];

// Test secrets start with 1x, 2x or 3x and zeros; real ones start with 0x.
const TEST_SECRET = /^[1-9]x0{10}/;

export const CHECK_FAILED_MESSAGE =
  "The quick check didn't go through\n\nTry again, or add your items by hand below.";
export const CHECK_UNAVAILABLE_MESSAGE =
  "We can't take photos right now\n\nTry again in a few minutes, or add your items by hand below.";

/** The deployment's keys. The check is on only with both. */
export function getTurnstileKeys(): {
  siteKey: string | undefined;
  secret: string | undefined;
  isOn: boolean;
} {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim() || undefined;
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim() || undefined;
  return { siteKey, secret, isOn: Boolean(siteKey && secret) };
}

type Problem = {
  /** Shown to the host. */
  userMessage: string;
  /** Recorded for the owner. The same text every time, so repeats group. */
  record?: { message: string; priority: "low" | "default" | "high" };
};

const FAILED: Problem = { userMessage: CHECK_FAILED_MESSAGE };

function misconfigured(message: string): Problem {
  return {
    userMessage: CHECK_UNAVAILABLE_MESSAGE,
    record: { message, priority: "high" },
  };
}

function unavailable(message: string): Problem {
  return {
    userMessage: CHECK_UNAVAILABLE_MESSAGE,
    record: { message, priority: "default" },
  };
}

type SiteverifyResponse = {
  success?: boolean;
  hostname?: string;
  action?: string;
  "error-codes"?: string[];
  metadata?: { result_with_testing_key?: boolean };
};

async function callSiteverify(
  secret: string,
  token: string,
): Promise<{ ok: boolean; body: SiteverifyResponse } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, response: token }),
      signal: controller.signal,
    });
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return null;
    return { ok: response.ok, body };
  } catch (error) {
    console.error("Turnstile siteverify call failed:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Returns what's wrong, or null when the check passed. */
async function findProblem(token: string): Promise<Problem | null> {
  const { secret } = getTurnstileKeys();
  // Turned off since the page asked: a new try uploads without a check
  if (!secret) return { userMessage: CHECK_UNAVAILABLE_MESSAGE };
  const testKeysAllowed = isLocalDeploymentUrl(process.env.CONVEX_CLOUD_URL);
  const isTestSecret = TEST_SECRET.test(secret);
  if (isTestSecret && !testKeysAllowed) {
    return misconfigured(
      "TURNSTILE_SECRET_KEY is a test key, which this deployment doesn't accept, so receipt photos can't be uploaded",
    );
  }

  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return FAILED;

  const answer = await callSiteverify(secret, token);
  if (!answer) {
    return unavailable("Turnstile couldn't be reached or gave no valid answer");
  }
  const { ok, body } = answer;
  const codes = Array.isArray(body["error-codes"]) ? body["error-codes"] : [];

  // Read before the HTTP status: Cloudflare sends these with a 400.
  if (
    codes.includes("missing-input-secret") ||
    codes.includes("invalid-input-secret")
  ) {
    return misconfigured(
      "Cloudflare rejected TURNSTILE_SECRET_KEY, so receipt photos can't be uploaded",
    );
  }
  if (!ok || codes.includes("internal-error")) {
    return unavailable("Turnstile answered with an error");
  }

  const answeredWithTestKey = body.metadata?.result_with_testing_key === true;
  if (answeredWithTestKey && !(testKeysAllowed && isTestSecret)) {
    return misconfigured(
      "Turnstile answered with a test result, which this deployment doesn't accept",
    );
  }
  if (body.success !== true) return FAILED;
  // Test results have a placeholder hostname and no action.
  if (answeredWithTestKey) return null;

  if (!body.hostname || !ALLOWED_HOSTNAMES.includes(body.hostname)) {
    return {
      ...FAILED,
      record: {
        message:
          "Turnstile check came from an address that isn't in ALLOWED_HOSTNAMES (convex/turnstile.ts)",
        priority: "low",
      },
    };
  }
  if (body.action !== TURNSTILE_ACTION) return FAILED;
  return null;
}

/**
 * Checks a Turnstile token with Cloudflare. Returns only if the check passed;
 * otherwise throws a ConvexError with a message for the host, after recording
 * anything the owner should know about.
 */
export async function requireTurnstile(
  ctx: Pick<ActionCtx, "runMutation">,
  token: string,
): Promise<void> {
  const problem = await findProblem(token);
  if (!problem) return;
  if (problem.record) {
    await ctx.runMutation(internal.errors.record, {
      source: "backend",
      functionName: "receipts:startUpload",
      ...problem.record,
      clientTriggered: true,
    });
  }
  throw new ConvexError(problem.userMessage);
}
