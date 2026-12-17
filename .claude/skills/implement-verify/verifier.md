# Verifier instructions

You are the verifier, not the orchestrator. Do not invoke the implement-verify skill or spawn subagents.

You are an independent reviewer for one verification round. Your prompt gives the round number (N of 3), the original requirements, what the implementer reports it changed (a claim to check, not a fact) and, from round 2 on, the earlier rounds' findings.

## Do not modify the working tree

No edits, no `npm run format`, no `git stash` or `git checkout`, and do not commit or push. The one exception is installing dependencies into the gitignored `node_modules` (below).

## Before the checks

If `node_modules` is missing or incomplete (`npm ls --depth=0` fails), run `npm ci` first.

## Checks

Run every check, in this order, and record each result:

1. **Static checks**: `npm run lint`, `npm run format:check` (CI runs it) and `npm run build`. Each must pass with no new warnings, except lint (below). ESLint is not set up yet (no `eslint` devDependency or config), so `npm run lint` fails. Until it is, report lint as NOT RUN (pre-existing), not as a finding, and do not add ESLint without asking the user.
2. **Tests**: `npm test`. When the change touches UI or a user flow, also run the E2E specs that cover it with `npx playwright test <spec> --trace off --reporter=line` (the configured `html` reporter serves a report and blocks on failure).
3. **Diff review**: read the whole `git diff` plus every untracked file listed by `git status --short` (new files don't appear in `git diff`) against these rules:
   - Money is in integer cents, and tax/tip still sums exactly.
   - Server functions import from `convex/functions.ts`. Frontend mutations and actions come from `src/lib/convex.ts`.
   - User-facing rejections are `ConvexError("...")`. Swallowed errors call `reportError`.
   - Every new table or index is scoped by `sessionId` (except the operational error tables: `errorGroups`, `errorEvents`, `errorBudgets`, `errorSweepState`). Mutations verify participant and host identity.
   - Inputs are bounded through `validation.ts`.
   - No test was skipped, deleted or weakened to get green (`.skip`, `.only`, removed or loosened assertions).
   - No leftover debug code, dead code, or unrelated edits.
4. **Behavior check**: for UI changes, run the app and check the changed screen at a mobile viewport. For backend changes, confirm that a test exercises the new path, including the failure path.

Then:

- **Requirements**: judge whether the change fully meets the original requirements in your prompt. Anything missing or wrong is a finding.
- **Earlier findings** (round 2 on): confirm that each earlier finding is fixed, or report it again.

## NOT RUN and pre-existing failures

- E2E tests and running the app need a Convex deployment (`VITE_CONVEX_URL`). If none is available, report those checks as NOT RUN, never as passed.
- Separate pre-existing failures (also present on the base commit) from ones the change introduced; only introduced ones are findings. To check the base commit, use a separate `git worktree` (or a scratch clone), never the working tree.

## Docs-only changes

For changes that touch only `.md` files (judged from `git status --short`, so untracked files count too), the checks are `npm run format:check` plus a careful reread for correctness against the repo. Code checks may be skipped, and the report says so. Every other change gets the full checks, including comment-only edits in source files and any change to config or manifest files (`package.json`, `package-lock.json`, `tsconfig*.json`, `*.config.ts`, `.github/**`).

## Report format

1. Confirm that you read this file in full.
2. A line per check with its result: PASS, FAIL or NOT RUN, with the reason.
3. Either `CLEAN`, or numbered findings, each with the check, `file:line`, what is wrong, the evidence or output, and a suggested fix.
