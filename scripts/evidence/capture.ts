/** Takes a scenario's screenshots against one running stack. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { Scenario, Shot, ShotContext, Step } from "./scenario.ts";
import { canonicalName, shotPath, shotViewport } from "./scenario.ts";
import type { SeededBill } from "./seed.ts";
import { errorMessage } from "./seed.ts";

export interface ShotResult {
  name: string;
  /** "before" / "after" with --compare, otherwise null. */
  side: string | null;
  file: string;
  as: string | null;
  participantId: Id<"participants"> | null;
  url: string;
  status: "ok" | "failed";
  error?: string;
  /** Screenshot of the page at the moment the shot failed, if one could be taken. */
  errorScreenshot?: string;
  /** Uncaught page errors and console errors seen while taking the shot. */
  pageErrors: string[];
}

const READY_TIMEOUT_MS = 15_000;
/** Default timeout for steps, element lookups and `run` hook locators. */
const STEP_TIMEOUT_MS = 10_000;

/**
 * Launches the project's Playwright Chromium. If its browser build is not
 * installed (this script never installs one), falls back to a globally
 * installed `playwright` package and the browser that comes with it.
 */
export async function launchBrowser(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (err) {
    if (!String(err).includes("Executable doesn't exist")) throw err;
    for (const root of globalNodeModules()) {
      const entry = path.join(root, "playwright", "index.mjs");
      if (!existsSync(entry)) continue;
      try {
        const global = (await import(pathToFileURL(entry).href)) as {
          chromium: typeof chromium;
        };
        return await global.chromium.launch();
      } catch {
        // Try the next location.
      }
    }
    throw new Error(
      `Playwright's Chromium is not installed for @playwright/test and no global playwright could launch one. Original error: ${String(err).split("\n")[0]}`,
    );
  }
}

function globalNodeModules(): string[] {
  const roots = [
    path.join(path.dirname(process.execPath), "..", "lib", "node_modules"),
  ];
  try {
    // npm_config_prefix (set by `npm --prefix`) would change the answer.
    const env = { ...process.env };
    delete env.npm_config_prefix;
    roots.push(
      execFileSync("npm", ["root", "-g"], { encoding: "utf8", env }).trim(),
    );
  } catch {
    // npm not on PATH.
  }
  return roots;
}

/**
 * Waits until the app has its data: network idle, the root rendered, and no
 * visible spinner or "Loading ...", "Connecting..." text.
 */
export async function waitForReady(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: READY_TIMEOUT_MS })
    .catch(() => {});
  try {
    await page.waitForFunction(
      () => {
        const root = document.getElementById("root");
        if (!root || root.childElementCount === 0) return false;
        const spinning = Array.from(
          document.querySelectorAll(".animate-spin"),
        ).some((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        });
        if (spinning) return false;
        return !/^\s*(Loading [^\n]*\.\.\.|Connecting\.\.\.|Reconnecting\.\.\.)\s*$/m.test(
          document.body.innerText,
        );
      },
      null,
      { timeout: READY_TIMEOUT_MS, polling: 100 },
    );
  } catch {
    const rendered = await page
      .evaluate(
        () => (document.getElementById("root")?.childElementCount ?? 0) > 0,
      )
      .catch(() => false);
    throw new Error(
      rendered
        ? `Page did not finish loading within ${READY_TIMEOUT_MS / 1000}s (spinner, "Loading..." or "Connecting..." still showing)`
        : `The app did not render within ${READY_TIMEOUT_MS / 1000}s (see pageErrors in manifest.json)`,
    );
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // Let entry transitions settle.
  await page.waitForTimeout(300);
}

async function runStep(page: Page, step: Step): Promise<void> {
  if ("click" in step) await page.locator(step.click).first().click();
  else if ("fill" in step)
    await page.locator(step.fill).first().fill(step.value);
  else if ("press" in step)
    await page.locator(step.press).first().press(step.key);
  else if ("scrollTo" in step)
    await page.locator(step.scrollTo).first().scrollIntoViewIfNeeded();
  else if ("waitFor" in step)
    await page.locator(step.waitFor).first().waitFor();
  else await page.waitForTimeout(step.wait);
}

async function captureOne(opts: {
  browser: Browser;
  scenario: Scenario;
  shot: Shot;
  baseURL: string;
  bill: SeededBill;
  client: ConvexHttpClient;
  file: string;
  result: ShotResult;
}): Promise<void> {
  const { browser, scenario, shot, baseURL, bill, client, file, result } = opts;
  const viewport = shotViewport(scenario, shot);
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
  });
  if (result.participantId !== null) {
    // What the app stores after joining (src/lib/sessionStorage.ts).
    await context.addInitScript(
      ([key, id]) => localStorage.setItem(key, id),
      [`split_session_${bill.code}`, result.participantId],
    );
  }
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  page.on("pageerror", (err) => result.pageErrors.push(err.message));
  let unmatchedRoute: string | null = null;
  page.on("console", (msg) => {
    if (msg.type() === "error") result.pageErrors.push(msg.text());
    // React Router warns when the app has no route for the URL (e.g. an
    // older commit in --compare), which would otherwise be a blank shot.
    if (msg.text().includes("No routes matched location")) {
      unmatchedRoute = msg.text();
    }
  });
  try {
    await page.goto(result.url);
    const notReady = await waitForReady(page).then(
      () => null,
      (err: unknown) => err,
    );
    if (unmatchedRoute !== null) {
      throw new Error(`The app has no page for this path: ${unmatchedRoute}`);
    }
    if (notReady !== null) throw notReady;
    if (
      result.as !== null &&
      result.url.includes(`/bill/${bill.code}`) &&
      (await page.locator("#join-name").count()) > 0
    ) {
      throw new Error(
        `Page shows the join form, so ${result.as}'s stored participant ID was not recognized`,
      );
    }
    for (const step of shot.steps ?? []) await runStep(page, step);
    if (shot.run) {
      const ctx: ShotContext = {
        page,
        baseURL,
        code: bill.code,
        sessionId: bill.sessionId,
        participants: bill.participants,
        hostId: bill.hostId,
        items: bill.items,
        fees: bill.fees,
        as: result.as,
        participantId: result.participantId,
        client,
        api,
        waitForReady: () => waitForReady(page),
      };
      await shot.run(page, ctx);
    }
    if (shot.steps?.length || shot.run) await waitForReady(page);
    const options = {
      path: file,
      animations: "disabled",
      caret: "hide",
    } as const;
    if (shot.element) {
      await page.locator(shot.element).first().screenshot(options);
    } else {
      if (shot.fullPage) {
        // Grow the viewport to the page height instead of Playwright's
        // fullPage, which leaves fixed elements (the bottom tab bar) mid-page.
        const height = await page.evaluate(
          () => document.documentElement.scrollHeight,
        );
        if (height > viewport.height) {
          await page.setViewportSize({ width: viewport.width, height });
          await waitForReady(page);
        }
      }
      await page.screenshot(options);
    }
  } catch (err) {
    result.status = "failed";
    result.error = errorMessage(err);
    const errorFile = file.replace(/\.png$/, ".error.png");
    try {
      await page.screenshot({ path: errorFile, timeout: 5000 });
      result.errorScreenshot = path.basename(errorFile);
    } catch {
      // Page is unusable; the error message is enough.
    }
  } finally {
    await context.close();
  }
}

export async function captureShots(opts: {
  browser: Browser;
  scenario: Scenario;
  baseURL: string;
  bill: SeededBill;
  client: ConvexHttpClient;
  outDir: string;
  side: string | null;
  log: (msg: string) => void;
}): Promise<ShotResult[]> {
  const { scenario, bill, baseURL, outDir, side, log } = opts;
  await mkdir(outDir, { recursive: true });
  const results: ShotResult[] = [];
  for (const shot of scenario.shots) {
    const as = shot.as === null ? null : canonicalName(scenario.bill, shot.as);
    const fileName = `${side ? `${side}-` : ""}${shot.name}.png`;
    const result: ShotResult = {
      name: shot.name,
      side,
      file: fileName,
      as,
      participantId: as === null ? null : bill.participants[as],
      url: baseURL + shotPath(shot, bill.code),
      status: "ok",
      pageErrors: [],
    };
    await captureOne({
      ...opts,
      shot,
      file: path.join(outDir, fileName),
      result,
    });
    log(
      result.status === "ok"
        ? `  ok      ${fileName}`
        : `  FAILED  ${fileName}: ${result.error}`,
    );
    results.push(result);
  }
  return results;
}

/** Shot results for a side whose setup failed before any capture. */
export function failedShots(
  scenario: Scenario,
  side: string | null,
  error: string,
): ShotResult[] {
  return scenario.shots.map((shot) => ({
    name: shot.name,
    side,
    file: `${side ? `${side}-` : ""}${shot.name}.png`,
    as: shot.as,
    participantId: null,
    url: "",
    status: "failed",
    error,
    pageErrors: [],
  }));
}
