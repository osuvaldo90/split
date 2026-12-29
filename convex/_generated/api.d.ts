/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as actions_modelHealth from "../actions/modelHealth.js";
import type * as actions_parseReceipt from "../actions/parseReceipt.js";
import type * as alerts from "../alerts.js";
import type * as calculations from "../calculations.js";
import type * as claimMaker from "../claimMaker.js";
import type * as claims from "../claims.js";
import type * as crons from "../crons.js";
import type * as e2eReceipt from "../e2eReceipt.js";
import type * as errors from "../errors.js";
import type * as fees from "../fees.js";
import type * as functions from "../functions.js";
import type * as items from "../items.js";
import type * as model from "../model.js";
import type * as participants from "../participants.js";
import type * as receiptNormalizer from "../receiptNormalizer.js";
import type * as receiptScans from "../receiptScans.js";
import type * as receipts from "../receipts.js";
import type * as scanLimit from "../scanLimit.js";
import type * as sessions from "../sessions.js";
import type * as test from "../test.js";
import type * as turnstile from "../turnstile.js";
import type * as validation from "../validation.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "actions/modelHealth": typeof actions_modelHealth;
  "actions/parseReceipt": typeof actions_parseReceipt;
  alerts: typeof alerts;
  calculations: typeof calculations;
  claimMaker: typeof claimMaker;
  claims: typeof claims;
  crons: typeof crons;
  e2eReceipt: typeof e2eReceipt;
  errors: typeof errors;
  fees: typeof fees;
  functions: typeof functions;
  items: typeof items;
  model: typeof model;
  participants: typeof participants;
  receiptNormalizer: typeof receiptNormalizer;
  receiptScans: typeof receiptScans;
  receipts: typeof receipts;
  scanLimit: typeof scanLimit;
  sessions: typeof sessions;
  test: typeof test;
  turnstile: typeof turnstile;
  validation: typeof validation;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
