"use node";

import { action } from "../functions";
import { v } from "convex/values";
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import { internal } from "../_generated/api";
import { RECEIPT_MODEL } from "../model";
import { E2E_RECEIPT_RESULT, shouldMockReceiptScan } from "../e2eReceipt";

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

// Response type for parsed receipt data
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

/**
 * Parse a receipt image using Claude Vision API.
 * The host scans the photo saved on their bill and gets structured receipt data.
 * Each scan uses up the pass from the photo's check before upload (see
 * receipts.ts), and scanning has a daily limit (see scanLimit.ts).
 * Uses structured outputs for guaranteed JSON responses and image validation.
 */
export const parseReceipt = action({
  args: {
    sessionId: v.id("sessions"),
    participantId: v.id("participants"),
    storageId: v.id("_storage"),
  },
  handler: async (ctx, args): Promise<ParsedReceipt> => {
    // Get the image blob from Convex storage
    const imageBlob = await ctx.storage.get(args.storageId);
    if (!imageBlob) {
      throw new Error("Image not found in storage");
    }

    // Photos the API would reject: tell the user instead of failing (and
    // alerting) on the API's HTTP 400.
    if (
      !(SUPPORTED_MEDIA_TYPES as readonly string[]).includes(imageBlob.type)
    ) {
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

    // Use up the photo's pass and count this scan toward today's limits. If
    // this throws, nothing is scanned.
    const reservation = await ctx.runMutation(internal.scanLimit.reserve, args);
    if (!reservation.allowed) {
      return {
        error: "scan_limit",
        rejection_reason: reservation.reason,
        description: "Scanning is done for today",
      };
    }

    const arrayBuffer = await imageBlob.arrayBuffer();
    const imageBytes = Buffer.from(arrayBuffer);

    // E2E tests: canned result for the fixture image on a local backend only
    // (see e2eReceipt.ts). Never true on a cloud deployment.
    if (
      shouldMockReceiptScan(
        process.env.CONVEX_CLOUD_URL,
        createHash("sha256").update(imageBytes).digest("hex"),
      )
    ) {
      return E2E_RECEIPT_RESULT;
    }

    // Convert image to base64
    const base64 = imageBytes.toString("base64");

    // Determine media type from blob
    const mediaType = imageBlob.type as (typeof SUPPORTED_MEDIA_TYPES)[number];

    // Initialize Anthropic client (API key from environment)
    const anthropic = new Anthropic({
      apiKey: process.env.ANTHROPIC_API_KEY,
    });

    // Call Claude Vision API with structured outputs
    const response = await anthropic.messages.create({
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
    });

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
  },
});
