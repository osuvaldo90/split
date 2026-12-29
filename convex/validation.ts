// convex/validation.ts
// Input validation helpers for security

import { ConvexError } from "convex/values";

// Max lengths for string inputs
export const MAX_NAME_LENGTH = 100;
export const MAX_ITEM_NAME_LENGTH = 200;

// Max value for money (in cents) - $100,000.00
export const MAX_MONEY_CENTS = 10_000_000;

// Max quantity for items
export const MAX_QUANTITY = 999;

// Shown when a joiner picked a host-added spot that is no longer free. The
// join screens compare against it to know when to drop the pick.
export const SPOT_GONE_MESSAGE =
  "That spot was just taken or removed. Pick another name or join with your own.";

// Names the Turnstile check that runs before a receipt photo is uploaded. The
// site sets it on the check and the backend expects it back (turnstile.ts).
export const TURNSTILE_ACTION = "receipt_upload";

// Validation functions that throw on invalid input
export function validateName(name: string, fieldName: string = "Name"): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new ConvexError(`${fieldName} cannot be empty`);
  }
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new ConvexError(
      `${fieldName} cannot exceed ${MAX_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

// The secret a browser joins with: 32 hex digits (see src/lib/joinKey.ts)
export function validateJoinKey(key: string): string {
  if (!/^[0-9a-f]{32}$/.test(key)) {
    throw new ConvexError("Invalid join key");
  }
  return key;
}

export function validateItemName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new ConvexError("Item name cannot be empty");
  }
  if (trimmed.length > MAX_ITEM_NAME_LENGTH) {
    throw new ConvexError(
      `Item name cannot exceed ${MAX_ITEM_NAME_LENGTH} characters`,
    );
  }
  return trimmed;
}

export function validateMoney(
  cents: number,
  fieldName: string = "Amount",
): number {
  if (!Number.isFinite(cents)) {
    throw new ConvexError(`${fieldName} must be a valid number`);
  }
  if (cents < 0) {
    throw new ConvexError(`${fieldName} cannot be negative`);
  }
  if (cents > MAX_MONEY_CENTS) {
    throw new ConvexError(`${fieldName} cannot exceed $100,000`);
  }
  if (!Number.isInteger(cents)) {
    throw new ConvexError(`${fieldName} must be a whole number (cents)`);
  }
  return cents;
}

export function validateQuantity(quantity: number): number {
  if (!Number.isFinite(quantity)) {
    throw new ConvexError("Quantity must be a valid number");
  }
  if (quantity < 1) {
    throw new ConvexError("Quantity must be at least 1");
  }
  if (quantity > MAX_QUANTITY) {
    throw new ConvexError(`Quantity cannot exceed ${MAX_QUANTITY}`);
  }
  if (!Number.isInteger(quantity)) {
    throw new ConvexError("Quantity must be a whole number");
  }
  return quantity;
}

export function validateTipPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    throw new ConvexError("Tip percent must be a valid number");
  }
  if (percent < 0) {
    throw new ConvexError("Tip percent cannot be negative");
  }
  if (percent > 100) {
    throw new ConvexError("Tip percent cannot exceed 100%");
  }
  return percent;
}
