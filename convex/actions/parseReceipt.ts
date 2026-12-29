"use node";

import {
  action,
  internalAction,
  recordActionError,
  reportedActionError,
} from "../functions";
import { ConvexError, v } from "convex/values";
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { RECEIPT_MODEL } from "../model";
import {
  E2E_RECEIPT_RESULT,
  isLocalDeploymentUrl,
  shouldMockReceiptScan,
  splitE2EPhoto,
} from "../e2eReceipt";
import { handwrittenTipCents, normalizeReceipt } from "../receiptNormalizer";
import { READING_DEADLINE_MS, type ScanFailure } from "../receiptScans";

const RECEIPT_VALIDATION_PROMPT = `Analyze this image and determine if it is a receipt (a purchase record from a store, restaurant, or service).

First, determine if this image is a receipt.

If it IS a receipt (is_receipt: true):
- Extract the merchant, items, subtotal, fees, discounts, gratuity, and total
- Provide your confidence (0.0 to 1.0) that this is a valid receipt
- Rules for extraction:
  - Prices must be numbers (not strings), in dollars (not cents), and never negative
  - If a field is unclear or missing, use null
  - fees: Extract ALL tax and fee line items from the receipt as an array
    - Each fee should have:
      - label: The EXACT text from the receipt (e.g., "Philadelphia Sales Tax", "Kitchen Appreciation Fee", "Liquor Tax")
      - amount: The dollar amount for that fee
    - Include all types: sales tax, liquor tax, service fees, gratuity charges, surcharges, etc.
    - If the receipt shows a single "Tax" line, use label "Tax"
    - If no taxes/fees are visible, return an empty array []
    - Do NOT combine multiple fees into one - keep them separate
    - Examples of fee labels you might see:
      - "Sales Tax", "PA Sales Tax", "Philadelphia Sales Tax"
      - "Liquor Tax", "Philadelphia Liquor Tax", "Alcohol Tax"
      - "Kitchen Appreciation Fee", "Service Fee", "Service Charge"
  - Discounts (coupons, promos, comps, happy hour prices, "10% off"):
    - If a discount applies to ONE specific item, subtract it from that item's price and do not list it anywhere else
      - Example: "Burger 12.00" followed by "Happy Hour -3.00" becomes one item: {"name": "Burger", "price": 9.00, "quantity": 1}
      - If the item's printed price is already reduced, use it as printed. Do NOT subtract the discount again
      - An item's price is never below 0 (a fully comped item has price 0)
      - If the item has quantity > 1, subtract the discount before splitting it
    - If a discount applies to the whole bill, or you can't tell which item it belongs to, add it to the discounts array
      - label: The EXACT text from the receipt (e.g., "$20 Coupon", "Loyalty 10% Off")
      - amount: The dollar amount taken off, as a POSITIVE number (e.g., "-20.00" becomes 20.00)
      - Never list a discount as an item or a fee
    - Ignore lines that only restate savings already counted (e.g., "You saved $5.00")
    - Payments (cash, card, gift card) are not discounts
    - If there are no whole-bill discounts, return an empty array []
  - IMPORTANT - Split quantity items for bill splitting:
    - If an item has quantity > 1, split it into SEPARATE items with quantity: 1 each
    - Example: "2 Pilsner $13" becomes TWO items: [{"name": "Pilsner", "price": 6.50, "quantity": 1}, {"name": "Pilsner", "price": 6.50, "quantity": 1}]
    - Divide the total price evenly among the split items
    - For odd divisions, add the extra cent to the first item (e.g., $10 / 3 = $3.34, $3.33, $3.33)
    - Common quantity patterns to detect and split:
      - Leading number: "2 Beer", "3x Tacos"
      - Trailing: "Beer (2)", "Tacos x3"
      - Multiplication notation: "2 @ $5.00"
    - Every item in the output must have quantity: 1
  - handwritten_tip: Detect HANDWRITTEN tip amounts on signed receipts
    - Look for pen/pencil marks in the tip or gratuity section
    - Only extract if the writing appears handwritten (not pre-printed)
    - If a dollar amount is written (e.g., "$5", "5.00", "$5.50"):
      - Set detected: true
      - Set amount to the numeric value
      - Set confidence based on handwriting legibility (0.0-1.0)
    - If "CASH", "ON TABLE", or similar text is written:
      - Set detected: true
      - Set amount: null
      - Include raw_text showing what was written
    - If a percentage is written (e.g., "20%"):
      - Set detected: false (we only handle dollar amounts)
    - If amount is crossed out and rewritten:
      - Use the final (uncrossed) value
    - If multiple amounts visible, use the one on the tip line specifically
    - Ignore pre-printed tip suggestions or calculations, even if circled
    - If no handwritten tip visible:
      - Set handwritten_tip: null

If it is NOT a receipt (is_receipt: false):
- Classify the rejection reason: landscape_photo, document, blurry, other
- Briefly describe what the image appears to be
- Provide your confidence (0.0 to 1.0) that this is NOT a receipt`;

// JSON schema for structured outputs - discriminated union
const receiptValidationSchema = {
  type: "object",
  properties: {
    is_receipt: { type: "boolean" },
    confidence: { type: "number" },
    // Present when is_receipt is true
    data: {
      type: "object",
      properties: {
        merchant: { type: ["string", "null"] },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              price: { type: "number" },
              quantity: { type: "number" },
            },
            required: ["name", "price", "quantity"],
            additionalProperties: false,
          },
        },
        subtotal: { type: ["number", "null"] },
        fees: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              amount: { type: "number" },
            },
            required: ["label", "amount"],
            additionalProperties: false,
          },
        },
        discounts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              amount: { type: "number" },
            },
            required: ["label", "amount"],
            additionalProperties: false,
          },
        },
        total: { type: ["number", "null"] },
        handwritten_tip: {
          type: ["object", "null"],
          properties: {
            detected: { type: "boolean" },
            amount: { type: ["number", "null"] }, // null for "CASH"/"ON TABLE"
            confidence: { type: "number" },
            raw_text: { type: "string" },
          },
          required: ["detected", "confidence"],
          additionalProperties: false,
        },
      },
      required: [
        "merchant",
        "items",
        "subtotal",
        "fees",
        "discounts",
        "total",
        "handwritten_tip",
      ],
      additionalProperties: false,
    },
    // Present when is_receipt is false
    rejection_reason: {
      type: "string",
      enum: ["landscape_photo", "document", "blurry", "other"],
    },
    description: { type: "string" },
  },
  required: ["is_receipt", "confidence"],
  additionalProperties: false,
} as const;

// Confidence threshold for accepting a receipt
const CONFIDENCE_THRESHOLD = 0.7;

// Type for handwritten tip detection
interface HandwrittenTip {
  detected: boolean;
  amount: number | null; // null for "CASH"/"ON TABLE"
  confidence: number;
  raw_text?: string;
}

export type RejectionReason =
  | "landscape_photo"
  | "document"
  | "blurry"
  | "other"
  // Checked before calling the API, which rejects these with an HTTP 400
  | "unsupported_format"
  | "too_large"
  // Scanning is done for today, for the whole app or for this bill
  | "daily_limit"
  | "bill_limit";

// Image types and size the Claude API accepts
const SUPPORTED_MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
] as const;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

type FailedReceipt = Extract<ParsedReceipt, { error: string }>;

// What reading a photo gives. Also the reply to old pages (see parseReceipt).
export type ParsedReceipt =
  | {
      merchant: string | null;
      items: Array<{ name: string; price: number; quantity: number }>;
      subtotal: number | null;
      fees: Array<{ label: string; amount: number }>;
      discounts: Array<{ label: string; amount: number }>;
      total: number | null;
      handwritten_tip?: HandwrittenTip | null;
    }
  | {
      error: string;
      raw: string;
    }
  | {
      error: string;
      rejection_reason: RejectionReason;
      description: string;
    };

// Type for structured output API response
type ReceiptValidationResponse =
  | {
      is_receipt: true;
      confidence: number;
      data: {
        merchant: string | null;
        items: Array<{ name: string; price: number; quantity: number }>;
        subtotal: number | null;
        fees: Array<{ label: string; amount: number }>;
        discounts: Array<{ label: string; amount: number }>;
        total: number | null;
        handwritten_tip: HandwrittenTip | null;
      };
    }
  | {
      is_receipt: false;
      confidence: number;
      rejection_reason: "landscape_photo" | "document" | "blurry" | "other";
      description: string;
    };

interface Scan {
  scanId: Id<"receiptScans">;
  storageId: Id<"_storage">;
}

/** How a scan ended. The scan's row says the same to the host's page. */
type ScanOutcome =
  | { status: "saved" }
  // A newer scan replaced it, or it was over already
  | { status: "dropped" }
  // The photo can't be scanned or read, or a limit is reached
  | { status: "rejected"; reply: FailedReceipt }
  // What it found can't be saved
  | { status: "refused"; message: string }
  | { status: "unexpected" };

/**
 * Runs a scan that was started (see receiptScans.ts) and saves what it finds.
 * Never throws: an unexpected failure ends the scan and is recorded here.
 */
async function scanAndSave(ctx: ActionCtx, scan: Scan): Promise<ScanOutcome> {
  const { scanId } = scan;
  try {
    const receipt = await readPhoto(ctx, scan);
    if (receipt === null) return { status: "dropped" };
    if ("error" in receipt) {
      const ended = await ctx.runMutation(internal.receiptScans.fail, {
        scanId,
        failure: toScanFailure(receipt),
      });
      return ended === "failed"
        ? { status: "rejected", reply: receipt }
        : { status: "dropped" };
    }
    // Convert dollars to cents (negative lines become discounts)
    const { items, fees } = normalizeReceipt(receipt);
    return await ctx.runMutation(internal.receiptScans.save, {
      scanId,
      items,
      fees,
      merchant: receipt.merchant,
      tip: handwrittenTipCents(receipt.handwritten_tip),
    });
  } catch (error) {
    // First end the scan, so the host isn't left waiting if recording fails
    let ended: "failed" | "replaced" | "over" = "failed";
    try {
      ended = await ctx.runMutation(internal.receiptScans.fail, {
        scanId,
        failure: { kind: "unexpected" },
      });
    } catch (failError) {
      console.error("Could not end the scan; its backstop will:", failError);
    }
    // "over": the backstop has recorded this scan's failure already
    if (ended !== "over") {
      // clientTriggered: a host starts scans
      await recordActionError(ctx, error, true, "actions/parseReceipt");
    }
    return { status: ended === "failed" ? "unexpected" : "dropped" };
  }
}

function toScanFailure(receipt: FailedReceipt): ScanFailure {
  // The model may leave the reason out, although it's asked for one
  if (!("rejection_reason" in receipt) || !receipt.rejection_reason) {
    const raw = "raw" in receipt ? receipt.raw.slice(0, 500) : "";
    return { kind: "unreadable", error: receipt.error, raw };
  }
  const reason = receipt.rejection_reason;
  return reason === "daily_limit" || reason === "bill_limit"
    ? { kind: "limit", reason }
    : { kind: "rejected", reason };
}

/** Runs the scan that receiptScans:start has just started. */
export const runScan = internalAction({
  args: { scanId: v.id("receiptScans"), storageId: v.id("_storage") },
  handler: async (ctx, args): Promise<null> => {
    await scanAndSave(ctx, args);
    return null;
  },
});

const EMPTY_RECEIPT: ParsedReceipt = {
  merchant: null,
  items: [],
  subtotal: null,
  fees: [],
  discounts: [],
  total: null,
  handwritten_tip: null,
};

/**
 * Only for pages loaded before receiptScans:start existed, which is what the
 * app calls now. Such a page waits for this reply and then saves what it says.
 * The server has saved the scan by then, so the reply is a receipt with nothing
 * on it: the page's own save is items:addBulk with no items, which changes
 * nothing on a bill the server has scanned.
 */
export const parseReceipt = action({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args): Promise<ParsedReceipt> => {
    const scanId: Id<"receiptScans"> = await ctx.runMutation(
      internal.receiptScans.startFromOldPage,
      args,
    );
    const outcome = await scanAndSave(ctx, {
      scanId,
      storageId: args.storageId,
    });
    switch (outcome.status) {
      case "saved":
      case "dropped":
        return EMPTY_RECEIPT;
      case "rejected":
        return outcome.reply;
      case "refused":
        throw new ConvexError(outcome.message);
      case "unexpected":
        throw reportedActionError();
    }
  },
});

/**
 * Reads the scan's photo. Checks the photo first, then counts the scan toward
 * the daily limits (see scanLimit.ts), then asks Claude. Returns null if the
 * scan was replaced before it was counted.
 */
async function readPhoto(
  ctx: ActionCtx,
  { scanId, storageId }: Scan,
): Promise<ParsedReceipt | null> {
  // Get the image blob from Convex storage
  const imageBlob = await ctx.storage.get(storageId);
  if (!imageBlob) {
    throw new Error("Image not found in storage");
  }

  // Photos the API would reject: tell the user instead of failing (and
  // alerting) on the API's HTTP 400.
  if (!(SUPPORTED_MEDIA_TYPES as readonly string[]).includes(imageBlob.type)) {
    return {
      error: "unsupported_image",
      rejection_reason: "unsupported_format",
      description: `Unsupported image type: ${imageBlob.type || "unknown"}`,
    };
  }
  if (imageBlob.size > MAX_IMAGE_BYTES) {
    return {
      error: "image_too_large",
      rejection_reason: "too_large",
      description: `Image is ${(imageBlob.size / 1024 / 1024).toFixed(1)} MB`,
    };
  }

  // Count this scan toward today's limits. If this throws, nothing is scanned.
  const reservation = await ctx.runMutation(internal.scanLimit.reserve, {
    scanId,
  });
  if (!reservation.allowed) {
    if (reservation.reason === "over") return null;
    return {
      error: "scan_limit",
      rejection_reason: reservation.reason,
      description: "Scanning is done for today",
    };
  }

  const imageBytes = new Uint8Array(await imageBlob.arrayBuffer());
  return await withDeadline(
    async (signal) =>
      (await mockReceipt(imageBytes, signal)) ??
      (await askClaude(ctx, imageBytes, imageBlob.type, signal)),
  );
}

/** Gives up on work that takes too long, and tells it to stop. */
async function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `Reading the receipt took over ${READING_DEADLINE_MS / 60_000} minutes`,
        ),
      );
      controller.abort();
    }, READING_DEADLINE_MS);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * E2E tests: the result for the fixture image, on a local backend only (see
 * e2eReceipt.ts). Always null on a cloud deployment.
 */
async function mockReceipt(
  photo: Uint8Array,
  signal: AbortSignal,
): Promise<ParsedReceipt | null> {
  const deploymentUrl = process.env.CONVEX_CLOUD_URL;
  if (!isLocalDeploymentUrl(deploymentUrl)) return null;
  const { image, resultUrl } = splitE2EPhoto(photo);
  const sha256 = createHash("sha256").update(image).digest("hex");
  if (!shouldMockReceiptScan(deploymentUrl, sha256)) return null;
  if (!resultUrl) return E2E_RECEIPT_RESULT;
  const response = await fetch(resultUrl, { signal });
  if (!response.ok) throw new Error(`E2E scan failed (${response.status})`);
  return (await response.json()) as ParsedReceipt;
}

/** Has the Claude Vision API read the photo, with structured outputs. */
async function askClaude(
  ctx: ActionCtx,
  imageBytes: Uint8Array,
  imageType: string,
  signal: AbortSignal,
): Promise<ParsedReceipt> {
  // Convert image to base64
  const base64 = Buffer.from(imageBytes).toString("base64");

  // Determine media type from blob
  const mediaType = imageType as (typeof SUPPORTED_MEDIA_TYPES)[number];

  // Initialize Anthropic client (API key from environment)
  const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
  });

  // Call Claude Vision API with structured outputs
  const response = await anthropic.messages.create(
    {
      model: RECEIPT_MODEL,
      // Sonnet 5.5 thinks adaptively by default; thinking tokens count toward
      // max_tokens, so leave headroom for both reasoning and the JSON output.
      max_tokens: 16000,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType,
                data: base64,
              },
            },
            {
              type: "text",
              text: RECEIPT_VALIDATION_PROMPT,
            },
          ],
        },
      ],
      output_config: {
        format: {
          type: "json_schema",
          schema: receiptValidationSchema,
        },
      },
    },
    { signal },
  );

  // Safety classifiers can decline a request (HTTP 200, no JSON body)
  if (response.stop_reason === "refusal") {
    // Usually the photo, not the code, so this alerts at low priority.
    await ctx.runMutation(internal.errors.record, {
      source: "backend",
      functionName: "actions/parseReceipt:parseReceipt",
      message: "Receipt scan was declined by the model (refusal)",
      priority: "low",
      clientTriggered: true,
    });
    return { error: "Receipt scan was declined by the model", raw: "" };
  }

  // Extract text from response - structured outputs guarantees valid JSON.
  // Thinking blocks may precede the text block, so find it by type.
  const textBlock = response.content.find((block) => block.type === "text");
  const responseText = textBlock?.type === "text" ? textBlock.text : "";

  // Parse the structured response
  const result = JSON.parse(responseText) as ReceiptValidationResponse;

  // Check for non-receipt or low confidence
  if (!result.is_receipt || result.confidence < CONFIDENCE_THRESHOLD) {
    // Return validation error with rejection reason
    if (!result.is_receipt) {
      return {
        error: "not_a_receipt",
        rejection_reason: result.rejection_reason,
        description: result.description,
      };
    }
    // Low confidence on receipt - treat as uncertain
    return {
      error: "low_confidence",
      rejection_reason: "other",
      description: `Image may be a receipt but confidence is low (${Math.round(result.confidence * 100)}%)`,
    };
  }

  // Valid receipt with sufficient confidence - return extracted data
  return result.data;
}
