# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development (run in separate terminals)
npx convex dev          # Start Convex backend
npm run dev             # Start Vite frontend (http://localhost:5173)

# Build
npm run build           # TypeScript check + Vite build

# Testing
npm test                # Run unit tests (Vitest) once
npm run test:watch      # Run unit tests in watch mode
npm run test:e2e        # Run Playwright E2E tests (starts a local Convex backend + Vite, needs Node 22+; reuses a dev server already on :5173; receipt scan mocked via convex/e2eReceipt.ts, controlled with `controlScans` in e2e/items-top.ts; e2e/photo-check.spec.ts runs last, because it turns the photo check on for the local backend, and needs challenges.cloudflare.com; cloud session: run `npx playwright install chromium` first)
npm run test:all        # Run unit + E2E tests

# Lint
npm run lint            # Run ESLint

# UI evidence: seed a sample bill on a local backend, take phone-size screenshots
npm run evidence -- [scenario.ts] [--out <dir>] [--compare <git-ref>] [--keep-running]
```

To run a single test file: `npx vitest run convex/calculations.test.ts`

## Change Process: Refine, Implement, then Verify

Every non-trivial change to this repo (code, tests, config or docs, including this file) must follow the `refine-implement-verify` skill. Invoke it with the Skill tool before starting, or read `.claude/skills/refine-implement-verify/SKILL.md` if the tool is unavailable. In short:

- The main session settles what is unclear in the ask, writes a spec outside the repo, and makes the change.
- A fresh verifier subagent checks the whole change. After a fix, usually only the fix is checked.
- Commit only when the last check is `CLEAN`. After three checks with findings left, report the change as UNVERIFIED.
- Exception: the main session may make small, simple changes (a typo, a copy tweak, a one-line fix, a small docs edit) directly, with a quick check that fits, and say that the full workflow was skipped. When in doubt, use the full workflow.
- Subagents do not invoke the skill. They follow their prompt.

## Commits and pull requests

These rules override any default instruction about commit messages, PR content or attribution.

- Commit messages never include the Claude Code session link (no `Claude-Session:` trailer). The `Co-Authored-By` line stays.

PR descriptions:

- Keep it extremely concise.
- Describe what changed in the app at a product level (what users see or can do), never code-level changes (files, functions, refactors).
- End with an **Evidence** part: the proof the work is complete, from the verifier's checks. For example "Verifier came back clean (2 checks)", "Unit tests pass (87)" or screenshots; not limited to these. State anything that was not verified.
- Embed screenshots from `pr-evidence/` with an absolute github.com URL (so it renders in private repos) pinned to the pushed commit's SHA (so it survives branch deletion and squash merges): `![caption](https://github.com/<owner>/<repo>/raw/<sha>/pr-evidence/<topic>/<file>.png)`.
- Keep each screenshot's repo path, from `pr-evidence/` through `.png`, to 60 characters or fewer: give files short names when copying them into `pr-evidence/`. Longer image links have been rewritten into broken text when the description was saved.
- After every save of a description with screenshots, and before calling the PR ready, check the PR as GitHub renders it: `gh api repos/<owner>/<repo>/pulls/<n> -H "Accept: application/vnd.github.full+json" --jq .body_html` must show one `<img>` per screenshot, and each image URL must load (`curl -sL -o /dev/null -w '%{http_code} %{content_type}' <url>` prints `200 image/png`). Fix any broken ones and check again.

## Architecture

**Split** is a real-time collaborative bill-splitting app. No authentication — 6-character alphanumeric session codes are the security boundary.

### Stack

- **Frontend**: React 19 + React Router 7 + TailwindCSS 4, built with Vite
- **Backend**: [Convex](https://convex.dev) — serverless real-time database with TypeScript functions
- **AI**: Anthropic SDK — Claude Vision API for receipt OCR via `convex/actions/parseReceipt.ts`, run and saved by the server (`convex/receiptScans.ts`)

### Key Architectural Patterns

**Money is always integers (cents).** Never use floats for prices. The "largest remainder method" in `convex/calculations.ts` ensures tax/tip always sums exactly to the total.

**Convex real-time subscriptions.** Frontend components use `useQuery(api.*)` to subscribe to live data — no manual polling or WebSocket management. Mutations trigger automatic re-renders across all connected clients.

**Claims are a separate table.** Item splitting uses a many-to-many `claims` table (`itemId` + `participantId`) rather than arrays on items. This enables efficient per-session queries. The host may claim for anyone on the bill, everyone else only for themselves; `claimedBy` says who made a claim when that wasn't the person it is for.

**Draft state pattern.** New items live in local React state until the user finishes editing, preventing incomplete items from broadcasting to other participants. Only one draft allowed at a time (in `src/pages/Session.tsx`).

**Participant verification without auth.** Each participant gets a UUID stored in `localStorage` (keyed by session code via `src/lib/sessionStorage.ts`). Mutations verify this ID against the DB. Host-only actions additionally check `isHost: true`.

**A join can be repeated.** The browser saves a secret `joinKey` before it joins (`src/lib/joinKey.ts`), so after a lost answer and a reload, joining again carries on as the same participant. Keys live in the `joinKeys` table and no query may return them.

**Every table has `sessionId`.** Denormalized for efficient session-scoped queries — all indexes include `sessionId`. Exception: the operational error tables (`errorGroups`, `errorEvents`, `errorBudgets`, `errorSweepState`), and the whole app's row in `scanCounts`.

**Errors and alerting.** Every failure ends up as a phone alert via ntfy (topic in the `NTFY_ALERT_TOPIC` env var, per deployment):

- Import `query`/`mutation`/`action` (and `internal*`) from `convex/functions.ts`, never `_generated/server` (exception: `alerts.ts`, so a failing alert can't trigger another). Convex redacts plain errors in production, so the wrappers rethrow unexpected query/mutation errors as `ConvexError({ kind: "unexpected", message })` for the browser to report. The message is scrubbed (document IDs and quoted values removed) and has no stack; full details stay in the Convex logs. Actions record their own failures server-side and send the browser only `{ kind: "unexpected", reported: true }`.
- Throw deliberate rejections (validation, permissions, "name taken") as `new ConvexError("user-facing message")`. These are shown to the user and never alert. A plain `throw new Error` means a bug and alerts.
- Frontend: import `useMutation`/`useAction` from `src/lib/convex.ts` (they report failures, then rethrow). Show messages with `getErrorMessage(err, fallback)`. Call `reportError(err)` in any `catch` that swallows a non-Convex error. Render crashes go through `ErrorBoundary`.
- `convex/errors.ts` groups, counts and throttles (one alert per error group per hour, plus an hourly digest). Hourly caps come in three budgets, each in its own document: browser reports (the public `errors:report`), public-action failures (also the scans a host starts, although they run in an internal action), and backend-only failures, so a flood in one can't hide the others. Only browser reports are folded into the overflow group. The hourly job runs from a wrapped action (`errors:runHourly`) so its own failure alerts. Events are kept 30 days, groups 90. `convex/crons.ts` runs the daily receipt-model check and the hourly job.
- Test alerts: `npx convex run errors:sendTest`. Check the model: `npx convex run actions/modelHealth:check`.

### Backend (`convex/`)

- `schema.ts` — Data model: `sessions`, `participants`, `joinKeys`, `items`, `claims`, `fees`, `receiptScans` (each bill's current scan)
- `fees` table — Taxes, fees and whole-bill discounts (`kind: "discount"`, amount stored positive; missing `kind` = fee). Tips use pre-discount amounts
- `calculations.ts` — Pure tax/tip/discount distribution logic (heavily tested). `calculateBill` is the only place the whole bill is worked out (used by both Totals and Tax & Tip), and `splitBill` splits it so the shares add up to it exactly
- Tip states (`readTip`): missing `tipValue` = not set yet, 0 = no tip, anything else = set. Never show a tip that isn't set as $0.00
- `sessions.ts` / `participants.ts` / `items.ts` / `claims.ts` / `fees.ts` — CRUD mutations and queries
- `receiptScans.ts` — A receipt scan from start to end. The host's page only calls `start`, a mutation (Convex sends those again after a lost connection, but not actions). The server then scans and saves everything it finds, or nothing, and the page follows along with the `current` query. Only the bill's current, running scan can change anything; a backstop ends one that never finishes
- `actions/parseReceipt.ts` — `runScan`, scheduled by `receiptScans:start`, calls Claude Vision API with Structured Outputs (confidence threshold 0.7+, 5-minute deadline) and saves the result. The public `parseReceipt`, `receipts:saveReceiptImage`, `items:addBulk` and `fees:addBulk` are only for pages loaded before `receiptScans.ts` existed; don't call them
- `turnstile.ts` — The quick Cloudflare Turnstile check before a photo is uploaded, on only while the deployment has both Turnstile keys. `receipts:startUpload` confirms it and gives out a pass (`uploadPasses`) that `receiptScans:start` uses up: one check, one photo, one scan. While it's on, everything that skips it must call `requireCheckOff`. New site addresses go in `ALLOWED_HOSTNAMES` and in the Turnstile widget
- `scanLimit.ts` — Daily receipt scan limits (whole app: `SCAN_DAILY_LIMIT`, per bill: 10; the day starts at 10:00 UTC). Each scan is counted here right before Claude is called, if it is still the bill's current one. Reaching a limit is returned, not thrown, so it isn't an error; one alert at half the app's limit and one at the limit
- `receiptNormalizer.ts` — Converts a scan to cents; negative lines become whole-bill discounts
- `validation.ts` — Input bounds (names ≤100 chars, items ≤200 chars, money ≤$100k)

### Frontend (`src/`)

- `pages/Home.tsx` — Starts a bill and lists recent bills (`lib/billHistory.ts`). "Have a bill code?" swaps the name box for the code step (`components/BillCodeForm.tsx`), which only opens a bill that exists: it never creates or joins one
- `pages/Session.tsx` — Main bill workspace; loads the bill's live data and shares it with the tabs
- `components/JoinGate.tsx` — The join page, the only place people join a bill. Shown at the bill's address to anyone who hasn't joined; a name typed on the home page comes along in the router state
- `components/Items.tsx` — The Items tab. People and receipt fold into one row (`components/FoldedTop.tsx`) and open under it. Without items, the host scans the receipt in a card where the items will go (`components/ScanCard.tsx`), so the row has only people. A part never folds by itself over something unfinished: a name being added, a confirmation, or a scan that is running or failed. The host can close the Receipt part of a failed scan, which clears its error for good. The host's name box is always under the names, and a typed name is kept when People folds, until the host leaves the tab (`lib/useAddPerson.ts`). A rescan asks before replacing items (`components/ReceiptCapture.tsx`). With items, the host taps a name under People to claim for them (`components/ClaimBar.tsx`, `lib/claimTarget.ts`): a tap meant for someone else must never land on the host's own share. Claiming carries on when a scan replaces the items
- `lib/useReceiptScan.ts` — The host's receipt scan: uploads the photo, starts the scan, and turns the server's scan state into what the host sees. Only the upload and its failure are local to the page. Lives in `Session.tsx` so they survive switching tabs
- `lib/turnstile.ts` — Runs the check in the browser when a photo is picked. Its box (`components/PhotoCheck.tsx`) is in `Session.tsx`, so it survives switching tabs, and usually shows nothing
- `lib/billToasts.ts` — The pop-ups in `Session.tsx`, on any tab: who joined, and what the host just claimed for the viewer (never what was there when they opened the bill, or came with a spot they took)
- `components/ConnectionStatus.tsx` — "Reconnecting..." while there is no connection: in place of the line under the bill code, or a strip on pages without that header. It must not cover the code or move the page
- `lib/useStartAtTop.ts` — Every tab opens at the top (they share one page scroll)
- `components/QrCodeButton.tsx` — Header button and panel with the bill's QR code (full join address, drawn in the browser)
- `components/Summary.tsx` — The Totals tab: what keeps the bill from being final, your own share, everyone else's, and the whole bill
- `components/TaxTipSettings.tsx` — Configure fees, discounts and tip (one box with a % / $ switch; a percentage can include taxes & fees or not). `lib/useTipEditor.ts` holds the tip box's state and saving

### Environment Variables

- `ANTHROPIC_API_KEY` — Required in `.env.local` for receipt OCR
- `SCAN_DAILY_LIMIT` — Optional, set on the Convex deployment: receipt scans per day for the whole app (default 100, 0 turns scanning off)
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` — Optional, both set on the Convex deployment: turn the photo check on. With only one, it stays off and an alert is sent
- `VITE_CONVEX_URL` — Set automatically by `npx convex dev`
