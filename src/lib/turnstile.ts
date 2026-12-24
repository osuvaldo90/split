// Runs the quick Cloudflare Turnstile check a receipt photo gets before it is
// uploaded. Most people see nothing; some are asked to tick a box. The token
// it returns goes to the backend, which confirms it (convex/turnstile.ts).

import { TURNSTILE_ACTION } from "../../convex/validation";
import { reportError } from "./errorReporting";

const SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCRIPT_TIMEOUT_MS = 15_000;
/** Doesn't count time a person spends on an interactive check. */
const CHECK_TIMEOUT_MS = 30_000;

/** Cloudflare's published test key that always passes. */
const ALWAYS_PASS_TEST_SITE_KEY = "1x00000000000000000000AA";

// Cloudflare's codes for a wrong key or a site address the widget doesn't
// list. These affect everyone, so they are reported.
const SETUP_ERROR = /^(1101|1102|4000)/;

type WidgetOptions = {
  sitekey: string;
  action: string;
  appearance: "interaction-only";
  size: "flexible";
  theme: "light";
  retry: "never";
  "refresh-expired": "never";
  "refresh-timeout": "never";
  "response-field": false;
  callback: (token: string) => void;
  "error-callback": (code?: string) => boolean;
  "expired-callback": () => void;
  "timeout-callback": () => void;
  "unsupported-callback": () => void;
  "before-interactive-callback": () => void;
  "after-interactive-callback": () => void;
};

type Turnstile = {
  render: (
    container: HTMLElement,
    options: WidgetOptions,
  ) => string | null | undefined;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

/** The check didn't pass or couldn't run. The message is for the host. */
export class PhotoCheckError extends Error {}

function couldNotLoad() {
  return new PhotoCheckError(
    "The quick check before upload couldn't load. Check your connection or ad blocker and try again, or add your items by hand below.",
  );
}

function didNotPass() {
  return new PhotoCheckError(
    "The quick check before upload didn't go through. Try again, or add your items by hand below.",
  );
}

let loading: Promise<Turnstile> | null = null;

/**
 * Loads Turnstile once. After a failure, the next call tries again. Failing
 * to load is not reported: it's usually one person's connection or ad blocker.
 */
export function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = null;
      reject(couldNotLoad());
    };
    const timer = setTimeout(fail, SCRIPT_TIMEOUT_MS);
    script.onerror = fail;
    script.onload = () => {
      if (!window.turnstile) return fail();
      clearTimeout(timer);
      resolve(window.turnstile);
    };
    script.async = true;
    script.src = SCRIPT_URL;
    document.head.append(script);
  });
  return loading;
}

function getSiteKey(): string {
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY;
  if (siteKey) return siteKey;
  if (import.meta.env.DEV) return ALWAYS_PASS_TEST_SITE_KEY;
  reportError(new Error("VITE_TURNSTILE_SITE_KEY is not set in this build"));
  throw couldNotLoad();
}

/**
 * Runs one check inside `container` and returns its token. Every call uses a
 * new widget and removes it afterwards, so a token is always fresh and nothing
 * from an earlier try can answer a later one. Throws PhotoCheckError if the
 * check fails, can't load or is aborted.
 */
export async function runPhotoCheck(
  container: HTMLElement,
  options: {
    signal: AbortSignal;
    /** Called with true while the person has something to do. */
    onInteractive: (interactive: boolean) => void;
  },
): Promise<string> {
  const { signal, onInteractive } = options;
  const sitekey = getSiteKey();
  const turnstile = await loadTurnstile();

  let widgetId: string | null | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(didNotPass());
      const startTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(fail, CHECK_TIMEOUT_MS);
      };
      if (signal.aborted) return fail();
      onAbort = fail;
      signal.addEventListener("abort", onAbort);

      startTimer();
      widgetId = turnstile.render(container, {
        sitekey,
        action: TURNSTILE_ACTION,
        appearance: "interaction-only",
        size: "flexible",
        theme: "light",
        retry: "never",
        "refresh-expired": "never",
        "refresh-timeout": "never",
        "response-field": false,
        callback: resolve,
        "error-callback": (code) => {
          if (SETUP_ERROR.test(String(code))) {
            reportError(new Error(`Turnstile setup problem: code ${code}`));
          }
          fail();
          return true; // Handled here, so Turnstile doesn't log it as well
        },
        "expired-callback": fail,
        "timeout-callback": fail,
        "unsupported-callback": fail,
        "before-interactive-callback": () => {
          // Give the person time; Turnstile ends it if they don't answer.
          clearTimeout(timer);
          onInteractive(true);
        },
        "after-interactive-callback": () => {
          startTimer();
          onInteractive(false);
        },
      });
      if (!widgetId) fail();
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
    if (widgetId) turnstile.remove(widgetId);
  }
}
