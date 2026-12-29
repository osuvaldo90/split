# Architecture Overview

Split is a mobile-first bill splitting app with real-time collaborative editing. No authentication required - session codes provide access control.

## Data Model

```
sessions
  |-- code (6-char alphanumeric, shareable)
  |-- hostName
  |-- subtotal, tax, gratuity (in cents)
  |-- tipType, tipValue
  |
  +-- participants (by sessionId)
  |     |-- name
  |     |-- isHost (boolean)
  |     |-- joinedAt
  |     |-- addedByHost (hasn't joined yet)
  |     |-- tookSpotIds (spots they took over after joining)
  |
  +-- joinKeys (by sessionId + key, participantId)
  |     Which browser joined as whom; never sent to a page
  |
  +-- items (by sessionId)
  |     |-- name
  |     |-- price (in cents)
  |     |-- quantity
  |
  +-- claims (by sessionId, itemId, participantId)
  |     |-- claimedBy (who made it, if someone else)
  |     Links participants to items they're paying for
  |
  +-- uploadPasses (by sessionId)
        One per passed photo check, used up by the photo's scan
```

**Key relationships:**

- A session has many participants and items
- Claims are a many-to-many join between participants and items
- All tables include denormalized `sessionId` for efficient session-scoped queries

## Key Patterns

### Claims Model

Multiple participants can claim the same item. The price splits equally among all claimants.

```typescript
// $10 item claimed by 3 people = $3.34 + $3.33 + $3.33
const shares = calculateItemShare(1000, 3); // [334, 333, 333]
```

- First N claimants get the extra cents when division is uneven
- Unclaimed items keep the bill from being final on Totals but don't block the flow
- Claims stored as separate records (not an array) for efficient queries
- The host can claim and unclaim for anyone on the bill, joined or not. `claimedBy` is saved only then, so the person can be told who did it; claiming an item the person already has changes nothing
- Someone who joined can take over a spot the host added: its claims move to them, and `tookSpotIds` links the deleted spot to them, so a host who is claiming for the spot carries on with them

### Real-time Sync (Convex)

All data changes broadcast automatically via Convex subscriptions.

```typescript
// This query automatically re-runs when any session data changes
const session = useQuery(api.sessions.get, { code });
```

- No manual polling or WebSocket management
- UI components subscribe to queries and update reactively
- Mutations trigger immediate optimistic updates

### Draft State for New Items

New items are created in local React state first, only saved to the database when the user finishes editing.

```typescript
// Local draft prevents empty items from appearing to other users
const [draft, setDraft] = useState<DraftItem | null>(null);
```

- Prevents "Item 1" placeholder from broadcasting
- Only one draft allowed at a time
- Draft commits to DB on blur/save

### Participant Verification

Session access uses `participantId` stored in localStorage, verified on load.

```typescript
// Verify participant still exists and belongs to this session
const participant = await ctx.db.get(participantId);
if (!participant || participant.sessionId !== session._id) {
  throw new Error("Invalid participant");
}
```

- Joining sends a secret key that the browser saved first (`src/lib/joinKey.ts`). If the answer is lost, joining again with the same key carries on as the same participant instead of finding the name taken
- Host identified by `isHost: true` flag
- Host-only actions (delete bill, remove items) check this flag
- Authorization happens in Convex mutations, not frontend

### Money Handling

All prices stored as integers (cents) to avoid floating point issues.

```typescript
// Store: 1999 cents, not 19.99
// Display: (price / 100).toFixed(2) -> "19.99"
```

- Subtotal, tax, tip, gratuity all in cents
- Math operations use integer arithmetic
- Format only at display time

### Proportional Distribution

`calculateBill` works out the whole bill (items - discount + fees + tip), unclaimed items included. Totals and Tax & Tip both use it, so they always show the same number. `splitBill` then splits the discount, each fee and the tip by each participant's share of the whole items subtotal. What nobody has claimed is one more part, whose share isn't charged to anyone.

```typescript
const bill = calculateBill({ items, fees, tipType, tipValue });
// One share per part; their totals add up to bill.total exactly
const shares = splitBill(bill, feeAmounts, tipType, [...people, unclaimed]);
```

- Uses largest-fractional-remainder method for rounding
- Guarantees no penny left behind or created
- A percentage tip is rounded once, on the whole bill, then split in proportion to what it is a percentage of
- When every item is free, fees and a dollar tip are split as if the items all cost the same
- Old bills keep their tax and gratuity on the session; `withLegacyFees` treats them as fees

### Tip States

| Saved `tipValue` | State   | Shown as                      |
| ---------------- | ------- | ----------------------------- |
| missing          | not set | "Not set yet", never as $0.00 |
| 0                | no tip  | "No tip"                      |
| any other value  | set     | The amount                    |

- `tipType` is `percent_total` (% of items, taxes & fees; the default), `percent_subtotal` (% of items) or `manual` (cents)
- `sessions.updateTip` without a `tipValue` saves "not set"; switching between % and $ does that too
- The bill is final when the tip is set (0 counts) and every item is claimed

### Receipt Scans

Once a photo is uploaded, its scan belongs to the server, so a lost connection, a reload or a closed page doesn't lose it.

1. The host's page uploads the photo and calls `receiptScans:start`, which saves the photo on the bill, records the scan in `receiptScans` and schedules the work
2. `actions/parseReceipt:runScan` has Claude read the photo (at most 5 minutes)
3. `receiptScans:save` saves the items, fees, merchant and handwritten tip in one mutation, or nothing if any part is invalid. A failure is kept on the scan until the host closes it or scans again
4. The page follows the scan with the `receiptScans:current` query

- Each bill has one current scan. A newer one replaces it, and an older result that comes in later is dropped
- A scan still running after 6 minutes is marked as failed
- Pages loaded before this existed still call `actions/parseReceipt:parseReceipt` and save the reply themselves. The server saves those scans too, replies with an empty receipt, and ignores the page's `items:addBulk` and `fees:addBulk`

### Photo Check

While a deployment has both Turnstile keys, each photo gets a quick Cloudflare Turnstile check before it's uploaded. Most people notice nothing. Without the keys, photos go straight to `receipts:generateUploadUrl`.

1. The page gets the site key from the `receipts:photoCheck` query, so it knows right away when the check is turned on or off
2. When a photo is picked, the browser runs the check (`src/lib/turnstile.ts`) and gets a token
3. `receipts:startUpload` checks that the caller is the bill's host, confirms the token with Cloudflare (`convex/turnstile.ts`), and returns an upload link and a pass
4. `receiptScans:start` uses up the pass. It must be the host's own, under an hour old, and from before the photo was uploaded

- Every photo and every new try gets a new check
- If the check fails or can't load, the host sees why, can try again, and can add items by hand
- A wrong secret, or Cloudflare not answering, refuses the upload and sends an alert
- Pages from before the check existed are asked to refresh
- Cloudflare's test keys work only on a local backend

### Daily Scan Limit

Receipt scanning has a daily limit for the whole app and for each bill, counted in the `scanCounts` table.

- Each scan is counted in one mutation (`convex/scanLimit.ts`) right before Claude reads the photo, and stays counted if it fails
- The day starts at 10:00 UTC (night or early morning in the US)
- At a limit the host sees a notice, and items can still be added by hand
- One phone alert at half the app's limit and one at the limit, each day

## Security Model

- **Session codes** are the access control boundary (6-char alphanumeric)
- **Authorization** checked in mutations:
  - Host-only: delete session, scan receipts, update totals via receipt
  - All participants: claim/unclaim items for themselves, edit items
  - Only the host claims/unclaims for others, on their own bill
- **Input validation** with bounds:
  - Names: 100 chars max
  - Item names: 200 chars max
  - Money: $100,000 max
  - Quantity: 999 max
- **Receipt storage** verifies session ownership before serving images

See `.planning/phases/11-security-review/SECURITY-AUDIT.md` for the full security audit.

## Key Files

| File                               | Purpose                                |
| ---------------------------------- | -------------------------------------- |
| `convex/schema.ts`                 | Data model definition                  |
| `convex/calculations.ts`           | Tax/tip distribution logic             |
| `convex/validation.ts`             | Input validation helpers               |
| `convex/claims.ts`                 | Claim/unclaim mutations                |
| `convex/receiptScans.ts`           | Receipt scans, run by the server       |
| `convex/turnstile.ts`              | Photo check before an upload           |
| `convex/scanLimit.ts`              | Daily receipt scan limits              |
| `convex/sessions.ts`               | Session CRUD and code generation       |
| `src/components/Summary.tsx`       | Totals: your share, others, whole bill |
| `src/components/Items.tsx`         | Items tab: people, scan card, items    |
| `src/lib/useReceiptScan.ts`        | Receipt upload, and the scan's state   |
| `src/components/ClaimableItem.tsx` | Item claiming UI                       |
| `src/components/InlineItem.tsx`    | Inline item editing                    |

## Design Decisions

Key decisions are documented in `.planning/STATE.md` under "Accumulated Context > Decisions". Notable ones:

- **No authentication** - Session codes are sufficient for casual bill splitting
- **Prices in cents** - Avoids floating point math errors
- **Denormalized sessionId** - Every table has sessionId for efficient scoped queries
- **Separate claims table** - Many-to-many allows item splitting without arrays
- **Draft state pattern** - Prevents incomplete items from broadcasting
