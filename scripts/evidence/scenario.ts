/**
 * Scenario types for `npm run evidence`, plus `defineScenario` and the
 * load-time validation. Pure code: no servers, no browser.
 *
 * A scenario file default-exports a scenario object. It may wrap it in
 * `defineScenario` for type checking, importing this file by absolute path
 * when the scenario lives outside the repo (it is plain TypeScript, so Node
 * runs it without a build step).
 */
import type { Page } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import type { api as convexApi } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";

export interface Viewport {
  width: number;
  height: number;
  /** Defaults to 2. */
  deviceScaleFactor?: number;
}

export interface ScenarioItem {
  /** Stable key, used for `ctx.items[key]` in `run` hooks. */
  key: string;
  name: string;
  /** Integer cents. */
  price: number;
  quantity?: number;
  /** Participant names (host or guests) who claim the item, in order. */
  claimedBy?: string[];
}

export interface ScenarioFee {
  label: string;
  /** Integer cents, positive for discounts too. */
  amount: number;
  /** Defaults to "fee". */
  kind?: "fee" | "discount";
}

/** Mirrors the app's tip modes (`sessions.updateTip`). */
export type ScenarioTip =
  | { type: "percent_subtotal" | "percent_total"; percent: number }
  | { type: "manual"; /** Integer cents. */ amount: number };

export interface ScenarioBill {
  host: string;
  guests?: string[];
  merchant?: string;
  items?: ScenarioItem[];
  /** Taxes, fees and discounts, as on the Tax & Tip tab. */
  fees?: ScenarioFee[];
  tip?: ScenarioTip;
}

/** Declarative step run before capture. Selectors are Playwright selectors. */
export type Step =
  | { click: string }
  | { fill: string; value: string }
  | { press: string; key: string }
  | { scrollTo: string }
  | { waitFor: string }
  | { wait: number };

export interface ShotContext {
  page: Page;
  baseURL: string;
  code: string;
  sessionId: Id<"sessions">;
  /** Participant IDs by name (host and guests). */
  participants: Record<string, Id<"participants">>;
  hostId: Id<"participants">;
  /** Item IDs by scenario key. */
  items: Record<string, Id<"items">>;
  /** Fee IDs by label. */
  fees: Record<string, Id<"fees">>;
  /** Whose view this shot shows (participant name), or null for a visitor. */
  as: string | null;
  participantId: Id<"participants"> | null;
  /** Client for mid-scenario queries and mutations against the same backend. */
  client: ConvexHttpClient;
  api: typeof convexApi;
  /** Waits until the page has loaded its data (no spinners or "Loading"). */
  waitForReady: () => Promise<void>;
}

export interface Shot {
  /** File name stem: letters, digits, `-` and `_`. Unique per scenario. */
  name: string;
  /** Participant name whose view to show, or null for someone not joined. */
  as: string | null;
  /**
   * Tab under /bill/<code>/ ("items", "taxtip", "summary"), or an absolute
   * path starting with "/" where `{code}` is replaced. Default "items".
   */
  path?: string;
  steps?: Step[];
  /** Raw Playwright escape hatch, run after `steps`. */
  run?: (page: Page, ctx: ShotContext) => Promise<void>;
  /** Capture only this element (Playwright selector). */
  element?: string;
  fullPage?: boolean;
  viewport?: Partial<Viewport>;
}

export interface Scenario {
  /** Optional one-line description, copied to manifest.json. */
  description?: string;
  bill: ScenarioBill;
  shots: Shot[];
  viewport?: Partial<Viewport>;
}

export function defineScenario(scenario: Scenario): Scenario {
  return scenario;
}

export const DEFAULT_VIEWPORT: Required<Viewport> = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
};

const SHOT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const STEP_KINDS = ["click", "fill", "press", "scrollTo", "waitFor", "wait"];

function isCents(n: unknown): boolean {
  return typeof n === "number" && Number.isInteger(n) && n >= 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkViewport(v: unknown, where: string, errors: string[]): void {
  if (v === undefined) return;
  if (!isRecord(v)) {
    errors.push(`${where}: viewport must be an object`);
    return;
  }
  for (const key of ["width", "height", "deviceScaleFactor"]) {
    const n = v[key];
    if (n !== undefined && (typeof n !== "number" || !(n > 0))) {
      errors.push(`${where}: viewport.${key} must be a positive number`);
    }
  }
}

function checkStep(step: unknown, where: string, errors: string[]): void {
  if (!isRecord(step)) {
    errors.push(`${where}: step must be an object`);
    return;
  }
  const kinds = Object.keys(step).filter((k) => STEP_KINDS.includes(k));
  if (kinds.length !== 1) {
    errors.push(
      `${where}: step needs exactly one of ${STEP_KINDS.join(", ")} (got ${JSON.stringify(step)})`,
    );
    return;
  }
  const kind = kinds[0];
  if (kind === "wait") {
    if (typeof step.wait !== "number" || step.wait < 0) {
      errors.push(`${where}: wait must be a number of milliseconds`);
    }
  } else if (typeof step[kind] !== "string" || step[kind] === "") {
    errors.push(`${where}: ${kind} must be a selector string`);
  }
  if (kind === "fill" && typeof step.value !== "string") {
    errors.push(`${where}: fill needs a string value`);
  }
  if (kind === "press" && typeof step.key !== "string") {
    errors.push(`${where}: press needs a key, e.g. "Enter"`);
  }
}

/**
 * Checks a loaded scenario and returns every problem found (empty when
 * valid), so the agent can fix them all at once.
 */
export function validateScenario(input: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return ["scenario must default-export an object (use defineScenario)"];
  }
  const bill = input.bill;
  const people = new Map<string, string>(); // lower-case -> as written
  if (!isRecord(bill)) {
    errors.push("bill is required");
  } else {
    if (typeof bill.host !== "string" || bill.host.trim() === "") {
      errors.push("bill.host must be a non-empty name");
    } else {
      people.set(bill.host.toLowerCase(), bill.host);
    }
    if (bill.guests !== undefined && !Array.isArray(bill.guests)) {
      errors.push("bill.guests must be an array of names");
    }
    for (const [i, guest] of ((bill.guests as unknown[]) ?? []).entries()) {
      if (typeof guest !== "string" || guest.trim() === "") {
        errors.push(`bill.guests[${i}] must be a non-empty name`);
      } else if (people.has(guest.toLowerCase())) {
        errors.push(
          `bill.guests[${i}]: "${guest}" is a duplicate name (names are case-insensitive)`,
        );
      } else {
        people.set(guest.toLowerCase(), guest);
      }
    }
    if (bill.merchant !== undefined && typeof bill.merchant !== "string") {
      errors.push("bill.merchant must be a string");
    }
    if (bill.items !== undefined && !Array.isArray(bill.items)) {
      errors.push("bill.items must be an array");
    }
    const keys = new Set<string>();
    for (const [i, item] of ((bill.items as unknown[]) ?? []).entries()) {
      const at = `bill.items[${i}]`;
      if (!isRecord(item)) {
        errors.push(`${at} must be an object`);
        continue;
      }
      if (typeof item.key !== "string" || item.key === "") {
        errors.push(`${at}.key must be a non-empty string`);
      } else if (keys.has(item.key)) {
        errors.push(`${at}.key "${item.key}" is used twice`);
      } else {
        keys.add(item.key);
      }
      if (typeof item.name !== "string" || item.name.trim() === "") {
        errors.push(`${at}.name must be a non-empty string`);
      }
      if (!isCents(item.price)) {
        errors.push(
          `${at}.price must be integer cents (e.g. 1250 for $12.50), got ${JSON.stringify(item.price)}`,
        );
      }
      if (
        item.quantity !== undefined &&
        !(Number.isInteger(item.quantity) && (item.quantity as number) >= 1)
      ) {
        errors.push(`${at}.quantity must be a positive integer`);
      }
      if (item.claimedBy !== undefined && !Array.isArray(item.claimedBy)) {
        errors.push(`${at}.claimedBy must be an array of names`);
      }
      for (const name of (item.claimedBy as unknown[]) ?? []) {
        if (typeof name !== "string" || !people.has(name.toLowerCase())) {
          errors.push(
            `${at}.claimedBy: unknown participant ${JSON.stringify(name)} (known: ${[...people.values()].join(", ")})`,
          );
        }
      }
    }
    if (bill.fees !== undefined && !Array.isArray(bill.fees)) {
      errors.push("bill.fees must be an array");
    }
    const labels = new Set<string>();
    for (const [i, fee] of ((bill.fees as unknown[]) ?? []).entries()) {
      if (
        !isRecord(fee) ||
        typeof fee.label !== "string" ||
        fee.label.trim() === ""
      ) {
        errors.push(`bill.fees[${i}].label must be a non-empty string`);
        continue;
      }
      if (labels.has(fee.label)) {
        errors.push(`bill.fees[${i}].label "${fee.label}" is used twice`);
      }
      labels.add(fee.label);
      if (!isCents(fee.amount)) {
        errors.push(`bill.fees[${i}].amount must be integer cents`);
      }
      if (
        fee.kind !== undefined &&
        fee.kind !== "fee" &&
        fee.kind !== "discount"
      ) {
        errors.push(`bill.fees[${i}].kind must be "fee" or "discount"`);
      }
    }
    const tip = bill.tip;
    if (tip !== undefined) {
      if (!isRecord(tip)) {
        errors.push("bill.tip must be an object");
      } else if (tip.type === "manual") {
        if (!isCents(tip.amount)) {
          errors.push("bill.tip.amount must be integer cents");
        }
      } else if (
        tip.type === "percent_subtotal" ||
        tip.type === "percent_total"
      ) {
        if (
          typeof tip.percent !== "number" ||
          tip.percent < 0 ||
          tip.percent > 100
        ) {
          errors.push("bill.tip.percent must be a number from 0 to 100");
        }
      } else {
        errors.push(
          'bill.tip.type must be "percent_subtotal", "percent_total" or "manual"',
        );
      }
    }
  }

  checkViewport(input.viewport, "scenario", errors);

  if (!Array.isArray(input.shots) || input.shots.length === 0) {
    errors.push("shots must be a non-empty array");
    return errors;
  }
  const names = new Set<string>();
  for (const [i, shot] of input.shots.entries()) {
    if (!isRecord(shot)) {
      errors.push(`shots[${i}] must be an object`);
      continue;
    }
    const at =
      typeof shot.name === "string" && shot.name
        ? `shot "${shot.name}"`
        : `shots[${i}]`;
    if (typeof shot.name !== "string" || !SHOT_NAME.test(shot.name)) {
      errors.push(
        `${at}: name must use only letters, digits, "-" and "_" (it becomes the file name)`,
      );
    } else if (names.has(shot.name.toLowerCase())) {
      errors.push(`${at}: duplicate shot name`);
    } else {
      names.add(shot.name.toLowerCase());
    }
    if (!("as" in shot)) {
      errors.push(
        `${at}: "as" is required (a participant name, or null for someone who has not joined)`,
      );
    } else if (shot.as !== null) {
      if (typeof shot.as !== "string" || !people.has(shot.as.toLowerCase())) {
        errors.push(
          `${at}: unknown participant ${JSON.stringify(shot.as)} in "as" (known: ${[...people.values()].join(", ")}, or null)`,
        );
      }
    }
    if (shot.path !== undefined && typeof shot.path !== "string") {
      errors.push(`${at}: path must be a string`);
    }
    if (shot.steps !== undefined && !Array.isArray(shot.steps)) {
      errors.push(`${at}: steps must be an array`);
    }
    for (const [j, step] of ((shot.steps as unknown[]) ?? []).entries()) {
      checkStep(step, `${at} steps[${j}]`, errors);
    }
    if (shot.run !== undefined && typeof shot.run !== "function") {
      errors.push(`${at}: run must be an async function (page, ctx) => {}`);
    }
    if (
      shot.element !== undefined &&
      (typeof shot.element !== "string" || shot.element === "")
    ) {
      errors.push(`${at}: element must be a selector string`);
    }
    if (shot.element !== undefined && shot.fullPage) {
      errors.push(`${at}: use element or fullPage, not both`);
    }
    checkViewport(shot.viewport, at, errors);
  }
  return errors;
}

/** Case-insensitive lookup of a participant name as written in the bill. */
export function canonicalName(bill: ScenarioBill, name: string): string {
  const all = [bill.host, ...(bill.guests ?? [])];
  const found = all.find((n) => n.toLowerCase() === name.toLowerCase());
  if (found === undefined) throw new Error(`Unknown participant "${name}"`);
  return found;
}

/** The URL path a shot opens. */
export function shotPath(shot: Shot, code: string): string {
  const path = shot.path ?? "items";
  if (path.startsWith("/")) return path.replaceAll("{code}", code);
  return `/bill/${code}/${path.replace(/^\/+/, "")}`;
}

export function shotViewport(
  scenario: Scenario,
  shot: Shot,
): Required<Viewport> {
  return { ...DEFAULT_VIEWPORT, ...scenario.viewport, ...shot.viewport };
}
