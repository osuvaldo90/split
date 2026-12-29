import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Where an error was detected
export const errorSource = v.union(
  v.literal("frontend"), // Browser: crashes, failed calls to the backend
  v.literal("backend"), // Recorded by a backend function itself
  v.literal("scheduled"), // A scheduled function that failed
  v.literal("healthcheck"), // Daily model/API key check
  v.literal("test"), // errors:sendTest
);

export const alertPriority = v.union(
  v.literal("low"),
  v.literal("default"),
  v.literal("high"),
);

// Whether a row in the fees table adds to the bill or takes off it
export const feeKind = v.union(v.literal("fee"), v.literal("discount"));

// Why a receipt scan failed. The page turns it into a message.
export const scanFailure = v.union(
  // The photo can't be used as a receipt
  v.object({
    kind: v.literal("rejected"),
    reason: v.union(
      v.literal("landscape_photo"),
      v.literal("document"),
      v.literal("blurry"),
      v.literal("other"),
      v.literal("unsupported_format"),
      v.literal("too_large"),
    ),
  }),
  // Scanning is done for the day (see scanLimit.ts): expected, not an error
  v.object({
    kind: v.literal("limit"),
    reason: v.union(v.literal("daily_limit"), v.literal("bill_limit")),
  }),
  // The model gave no usable answer
  v.object({
    kind: v.literal("unreadable"),
    error: v.string(),
    raw: v.string(),
  }),
  // What was scanned broke a rule, e.g. a fee over the maximum
  v.object({ kind: v.literal("refused"), message: v.string() }),
  // Anything else. Recorded in errorGroups; the host gets a general message.
  v.object({ kind: v.literal("unexpected") }),
);

export default defineSchema({
  // Sessions represent a bill-splitting event
  sessions: defineTable({
    code: v.string(), // 6-char alphanumeric code for sharing
    hostName: v.string(), // Display name of session creator
    createdAt: v.number(), // Unix timestamp
    receiptImageId: v.optional(v.id("_storage")), // Convex file storage ID
    subtotal: v.optional(v.number()), // Parsed from receipt
    tax: v.optional(v.number()), // Parsed from receipt
    gratuity: v.optional(v.number()), // Auto-gratuity from receipt (in cents)
    merchant: v.optional(v.string()), // Parsed from receipt
    tipType: v.optional(
      v.union(
        v.literal("percent_subtotal"), // Tip on subtotal only
        v.literal("percent_total"), // Tip on subtotal + tax
        v.literal("manual"), // Manual dollar amount
      ),
    ),
    tipValue: v.optional(v.number()), // Percentage or dollar amount
  }).index("by_code", ["code"]), // Lookup sessions by share code

  // Participants are people in a session
  participants: defineTable({
    sessionId: v.id("sessions"),
    name: v.string(), // Display name
    isHost: v.boolean(), // Host has extra controls
    joinedAt: v.number(), // Unix timestamp
    // True while this is a placeholder the host added by name. A joiner who
    // picks it (or types the same name) takes it over: it gets their spelling
    // of the name and the flag is cleared. Someone who already joined can take
    // it over too: they get its claims and it is deleted. Before and after, the
    // host can claim items for them.
    addedByHost: v.optional(v.boolean()),
    // The placeholders (now deleted) that they took over after joining, so that
    // a host who is claiming for one carries on with whoever took it
    tookSpotIds: v.optional(v.array(v.id("participants"))),
  }).index("by_session", ["sessionId"]), // List participants in a session

  // Which browser joined as whom. The key is a secret the browser makes before
  // it joins, so that it can carry on as the same participant if the answer
  // never arrived. Kept out of participants because every page on the bill gets
  // those whole: no query may return a key.
  joinKeys: defineTable({
    sessionId: v.id("sessions"),
    key: v.string(),
    participantId: v.id("participants"),
  })
    .index("by_session_and_key", ["sessionId", "key"])
    .index("by_participant", ["participantId"]),

  // Items are line items from the receipt
  items: defineTable({
    sessionId: v.id("sessions"),
    name: v.string(), // Item description
    price: v.number(), // Price in cents (avoid floating point)
    quantity: v.number(), // Usually 1, but receipts may show "2 x $5.00"
  }).index("by_session", ["sessionId"]), // List items in a session

  // Claims link participants to items they're paying for
  claims: defineTable({
    sessionId: v.id("sessions"), // Denormalized for efficient queries
    itemId: v.id("items"),
    participantId: v.id("participants"), // Who the claim is for
    // Who made it, if that was someone else (the host). Missing for claims
    // people make themselves, and for all claims from before this was saved.
    claimedBy: v.optional(v.id("participants")),
  })
    .index("by_session", ["sessionId"]) // All claims in a session
    .index("by_item", ["itemId"]) // Who claimed this item?
    .index("by_participant", ["participantId"]), // What did this person claim?

  // Fees are tax, fee and whole-bill discount line items (multiple per session)
  fees: defineTable({
    sessionId: v.id("sessions"),
    label: v.string(), // Exact text from receipt (e.g., "Philadelphia Liquor Tax")
    amount: v.number(), // Amount in cents, positive for discounts too
    kind: v.optional(feeKind), // Missing means "fee"
  }).index("by_session", ["sessionId"]), // List fees in a session

  // The bill's current receipt scan (see receiptScans.ts). At most one row per
  // bill: a new scan deletes the old row and adds its own, so the row's _id
  // identifies the scan, and _creationTime is when it started. The row stays
  // after the scan is over.
  receiptScans: defineTable({
    sessionId: v.id("sessions"),
    storageId: v.id("_storage"), // The photo
    state: v.union(
      v.object({ status: v.literal("running") }),
      v.object({ status: v.literal("done") }), // The bill has its items
      v.object({
        status: v.literal("failed"),
        failure: scanFailure,
        failedAt: v.number(),
        dismissed: v.boolean(), // The host closed the message
      }),
    ),
  }).index("by_session", ["sessionId"]),

  // One row per passed photo check (see receipts.ts). The scan of its photo
  // deletes it.
  uploadPasses: defineTable({
    sessionId: v.id("sessions"),
    participantId: v.id("participants"), // The host who passed it
  }),

  // --- Operational tables (not session-scoped) ---

  // One row per distinct error (same source + function + message).
  // Counts every occurrence; alerting is throttled per group.
  errorGroups: defineTable({
    signature: v.string(), // Hash of source + functionName + normalized message
    source: errorSource,
    functionName: v.optional(v.string()), // e.g. "participants:join"
    message: v.string(), // First occurrence's message (truncated)
    priority: alertPriority,
    count: v.number(), // Total occurrences, ever
    unalertedCount: v.number(), // Occurrences since the last alert
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    lastAlertedAt: v.optional(v.number()),
  })
    .index("by_signature", ["signature"])
    .index("by_unalerted", ["unalertedCount"])
    .index("by_lastSeenAt", ["lastSeenAt"]),

  // Individual occurrences with details (capped per hour; counts in
  // errorGroups are never capped).
  errorEvents: defineTable({
    groupId: v.id("errorGroups"),
    occurredAt: v.number(),
    message: v.string(),
    stack: v.optional(v.string()),
    url: v.optional(v.string()), // Path only, session codes removed
    userAgent: v.optional(v.string()),
    requestId: v.optional(v.string()), // Convex request ID, for log lookup
  }).index("by_group", ["groupId"]),

  // Hourly rate-limit counters, one document per budget (see errors.ts), so
  // a flood in one budget never writes the documents the others use.
  errorBudgets: defineTable({
    budget: v.union(
      v.literal("browser"),
      v.literal("publicAction"),
      v.literal("server"),
    ),
    hourStart: v.number(),
    alertsThisHour: v.number(),
    eventsThisHour: v.number(),
  }).index("by_budget", ["budget"]),

  // Receipt scans counted today (see scanLimit.ts): one row per bill, plus one
  // without a sessionId for the whole app. Rows are reset in place each day.
  scanCounts: defineTable({
    sessionId: v.optional(v.id("sessions")), // Missing means the whole app
    dayStart: v.number(), // Start of the scan day the count is for
    count: v.number(),
    // Phone alerts sent that day (only on the whole app's row)
    halfAlertSent: v.optional(v.boolean()),
    limitAlertSent: v.optional(v.boolean()),
  }).index("by_session", ["sessionId"]),

  // Singleton: watermark for the hourly failed-scheduled-function sweep.
  errorSweepState: defineTable({
    lastSweepAt: v.number(),
  }),
});
