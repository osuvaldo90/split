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
npm run test:e2e        # Run Playwright E2E tests
npm run test:all        # Run unit + E2E tests

# Lint
npm run lint            # Run ESLint
```

To run a single test file: `npx vitest run convex/calculations.test.ts`

## Change Process: Implement, then Verify (up to 3 rounds)

Every code change goes through one implement phase and then up to three verification rounds. Do not call a change done, commit it, or report it as complete until a round passes cleanly.

### 1. Implement

- Before writing code, read the files you'll touch and the patterns nearby (for example `convex/functions.ts` wrappers, `src/lib/convex.ts` hooks, integer cents).
- Make the smallest change that fully meets the request. Add or update tests with it: unit tests for logic in `convex/`, E2E tests in `e2e/` for user-visible flows.
- Ask before adding a new dependency.

### 2. Verify (one round)

Run every check, in this order, and record the result of each:

1. **Static checks**: `npm run lint` and `npm run build`. Both must pass with no new warnings.
2. **Tests**: `npm test`. When the change touches UI or a user flow, also run the E2E specs that cover it (`npx playwright test <spec> --trace off`).
3. **Diff review**: read the whole `git diff` against these rules:
   - Money is in integer cents, and tax/tip still sums exactly.
   - Server functions import from `convex/functions.ts`. Frontend mutations and actions come from `src/lib/convex.ts`.
   - User-facing rejections are `ConvexError("...")`. Swallowed errors call `reportError`.
   - Every new table or index is scoped by `sessionId`. Mutations verify participant and host identity.
   - Inputs are bounded through `validation.ts`.
   - No leftover debug code, dead code, or unrelated edits.
4. **Behavior check**: for UI changes, run the app and check the changed screen at a mobile viewport. For backend changes, confirm that a test exercises the new path, including the failure path.

### 3. Fix and repeat

- If any check fails, fix the cause (never skip or weaken a test to get green) and start a new round from step 1. A fix can break something you already checked.
- Stop as soon as a round passes with no fixes needed. That is the only state in which the change counts as complete.
- **Hard limit: 3 verification rounds.** If round 3 still finds problems, stop and report to the user: what passes, what still fails (with output), and what you suspect. Do not keep iterating, and do not present the change as done.

### Reporting

When finishing, state how many rounds it took and what each one found and fixed, for example: "Round 1: lint error, fixed. Round 2: clean." If a check could not run (for example, E2E needs a Convex deployment that isn't available), say so explicitly rather than counting it as passed.

## Architecture

**Split** is a real-time collaborative bill-splitting app. No authentication — 6-character alphanumeric session codes are the security boundary.

### Stack

- **Frontend**: React 19 + React Router 7 + TailwindCSS 4, built with Vite
- **Backend**: [Convex](https://convex.dev) — serverless real-time database with TypeScript functions
- **AI**: Anthropic SDK — Claude Vision API for receipt OCR via `convex/actions/parseReceipt.ts`

### Key Architectural Patterns

**Money is always integers (cents).** Never use floats for prices. The "largest remainder method" in `convex/calculations.ts` ensures tax/tip always sums exactly to the total.

**Convex real-time subscriptions.** Frontend components use `useQuery(api.*)` to subscribe to live data — no manual polling or WebSocket management. Mutations trigger automatic re-renders across all connected clients.

**Claims are a separate table.** Item splitting uses a many-to-many `claims` table (`itemId` + `participantId`) rather than arrays on items. This enables efficient per-session queries.

**Draft state pattern.** New items live in local React state until the user finishes editing, preventing incomplete items from broadcasting to other participants. Only one draft allowed at a time (in `src/pages/Session.tsx`).

**Participant verification without auth.** Each participant gets a UUID stored in `localStorage` (keyed by session code via `src/lib/sessionStorage.ts`). Mutations verify this ID against the DB. Host-only actions additionally check `isHost: true`.

**Every table has `sessionId`.** Denormalized for efficient session-scoped queries — all indexes include `sessionId`. Exception: the operational error tables (`errorGroups`, `errorEvents`, `errorBudgets`, `errorSweepState`).

**Errors and alerting.** Every failure ends up as a phone alert via ntfy (topic in the `NTFY_ALERT_TOPIC` env var, per deployment):

- Import `query`/`mutation`/`action` (and `internal*`) from `convex/functions.ts`, never `_generated/server` (exception: `alerts.ts`, so a failing alert can't trigger another). Convex redacts plain errors in production, so the wrappers rethrow unexpected query/mutation errors as `ConvexError({ kind: "unexpected", message })` for the browser to report. The message is scrubbed (document IDs and quoted values removed) and has no stack; full details stay in the Convex logs. Actions record their own failures server-side and send the browser only `{ kind: "unexpected", reported: true }`.
- Throw deliberate rejections (validation, permissions, "name taken") as `new ConvexError("user-facing message")`. These are shown to the user and never alert. A plain `throw new Error` means a bug and alerts.
- Frontend: import `useMutation`/`useAction` from `src/lib/convex.ts` (they report failures, then rethrow). Show messages with `getErrorMessage(err, fallback)`. Call `reportError(err)` in any `catch` that swallows a non-Convex error. Render crashes go through `ErrorBoundary`.
- `convex/errors.ts` groups, counts and throttles (one alert per error group per hour, plus an hourly digest). Hourly caps come in three budgets, each in its own document: browser reports (the public `errors:report`), public-action failures, and backend-only failures, so a flood in one can't hide the others. Only browser reports are folded into the overflow group. The hourly job runs from a wrapped action (`errors:runHourly`) so its own failure alerts. Events are kept 30 days, groups 90. `convex/crons.ts` runs the daily receipt-model check and the hourly job.
- Test alerts: `npx convex run errors:sendTest`. Check the model: `npx convex run actions/modelHealth:check`.

### Backend (`convex/`)

- `schema.ts` — Data model: `sessions`, `participants`, `items`, `claims`, `fees`
- `calculations.ts` — Pure tax/tip distribution logic (heavily tested)
- `sessions.ts` / `participants.ts` / `items.ts` / `claims.ts` / `fees.ts` — CRUD mutations and queries
- `actions/parseReceipt.ts` — Calls Claude Vision API with Structured Outputs, confidence threshold 0.7+
- `validation.ts` — Input bounds (names ≤100 chars, items ≤200 chars, money ≤$100k)

### Frontend (`src/`)

- `pages/Home.tsx` — Create/join sessions, local history via `lib/billHistory.ts`
- `pages/Session.tsx` — Main bill workspace; manages receipt processing state machine
- `components/Summary.tsx` — Per-person breakdown (subtotal + proportional tax/tip)
- `components/TaxTipSettings.tsx` — Configure tax/tip (percent of subtotal, percent of total, or fixed)

### Environment Variables

- `ANTHROPIC_API_KEY` — Required in `.env.local` for receipt OCR
- `VITE_CONVEX_URL` — Set automatically by `npx convex dev`
