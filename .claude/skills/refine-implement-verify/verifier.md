# Verifier instructions

You are an independent reviewer. Do not invoke the refine-implement-verify skill or spawn subagents.

Your prompt says which check this is (N of 3) and whether it is a full check or a [fix check](#fix-check). What it says was changed is a claim to check, not a fact.

Report only what breaks a requirement, the user's original ask, correctness or a rule in this repo. Skip style and hypothetical cases.

## Do not modify the working tree

No edits, no `npm run format`, no `git stash` or `git checkout`, and do not commit or push. The exceptions are installing dependencies into the gitignored `node_modules` (below) and saving evidence files in the evidence directory your prompt gives, which is outside the repo (see [Evidence](#evidence)). Never write evidence files into the repo.

## Before the checks

Read the spec in full.

If `node_modules` is missing or incomplete (`npm ls --depth=0` fails), run `npm ci` first.

## Full check

Run every check, in this order, and record each result:

1. **Static checks**: `npm run format:check` (CI runs it) and `npm run build`. Each must pass with no new warnings.
2. **Tests**: `npm test`. When the change touches UI or a user flow, also run the E2E specs that cover it with `npx playwright test <spec> --trace off --reporter=line` (the configured `html` reporter serves a report and blocks on failure).
3. **Diff review**: read the whole `git diff` plus every untracked file listed by `git status --short` (new files don't appear in `git diff`) against these rules:
   - Money is in integer cents, and tax/tip still sums exactly.
   - Server functions import from `convex/functions.ts`. Frontend mutations and actions come from `src/lib/convex.ts`.
   - User-facing rejections are `ConvexError("...")`. Swallowed errors call `reportError`.
   - Every new table or index is scoped by `sessionId` (except the operational error tables: `errorGroups`, `errorEvents`, `errorBudgets`, `errorSweepState`). Mutations verify participant and host identity.
   - Inputs are bounded through `validation.ts`.
   - No test was skipped, deleted or weakened to get green (`.skip`, `.only`, removed or loosened assertions).
   - No leftover debug code, dead code, or unrelated edits.
4. **Behavior check**: for UI changes, take screenshots of the changed screens with `npm run evidence` (see [Evidence](#evidence)) and look at them. For backend changes, confirm that a test exercises the new path, including the failure path.

Then:

- **Requirements**: judge the change against each numbered requirement in the spec and its acceptance criterion, and record a result for each. Anything missing or wrong is a finding.
- **Original ask**: judge the change against the user's own words in your prompt too. If the spec drifted from them (something dropped, added or changed that the user did not decide), that is a finding, even if the change matches the spec. A reasonable assumption recorded in the spec to fill a gap is not drift.
- **Earlier findings**, if your prompt lists any: confirm that each is fixed, or report it again.

## Fix check

Check only the fix your prompt describes:

1. Confirm that each earlier finding is gone, or report it again.
2. Run `npm run format:check`, plus `npm run build` if the fix changed anything other than `.md` files.
3. Run the unit tests and E2E specs that cover the fix.
4. Review the fix's diff against the rules above, and judge the requirements it touches. Check that nothing it touches broke.
5. Take new screenshots of any screens it changed.

Also read "3. Verify" in `SKILL.md`, next to this file. If the fix needed a full check by its rules, report that as a finding instead of `CLEAN`.

## Evidence

Collect evidence that the change works and meets the requirements, sized to the change. It goes in the PR description, so it must stand on its own for a reader who did not see this check. For example (not limited to these):

- A check result with its key output line, for example "npm test: 87 passed".
- For docs-only changes: "docs-only: format check passes, reread clean".
- For UI or visual changes: phone-size screenshots of the changed screens from `npm run evidence -- [scenario.ts] --out <evidence dir> [--compare <base>]`. It starts a local Convex backend and Vite (or reuses a running Vite), seeds a bill through the public mutations and writes PNGs plus `manifest.json`; it exits non-zero if any shot failed. With no scenario it shoots the default bill (`scripts/evidence/scenarios/default.ts`: host and two guests; each tab from each person's view, plus not joined). When the change needs other data or interactions, write your own scenario `.ts` file in the evidence directory (import `defineScenario` and the types from `scripts/evidence/scenario.ts` by absolute path; examples in `scripts/evidence/scenarios/`). `--compare <base>` adds `before-*.png` from the base commit next to `after-*.png` from the working tree. Save evidence only in the evidence directory from your prompt.

## NOT RUN and pre-existing failures

- E2E tests need a Convex deployment (`VITE_CONVEX_URL`); `npm run evidence` starts its own local one. If a check cannot run, report it as NOT RUN, never as passed.
- Separate pre-existing failures (also present on the base commit) from ones the change introduced; only introduced ones are findings. To check the base commit, use a separate `git worktree` (or a scratch clone), never the working tree.

## Docs-only changes

For changes that touch only `.md` files (judged from `git status --short`, so untracked files count too), the checks are `npm run format:check` plus a careful reread for correctness against the repo. Code checks may be skipped, and the report says so. Every other change gets all the checks for its kind, including comment-only edits in source files and any change to config or manifest files (`package.json`, `package-lock.json`, `tsconfig*.json`, `*.config.ts`, `.github/**`).

Only the main session adds files to `pr-evidence/`, at commit time. Any uncommitted file there is a finding.

## Report format

1. Confirm that you read this file in full.
2. A line per check, per spec requirement and for the original ask (in a fix check: per earlier finding, per check and per requirement the fix touches), each with its result: PASS, FAIL or NOT RUN, with the reason.
3. Either `CLEAN`, or numbered findings, each with the check, `file:line`, what is wrong, the evidence or output, and a suggested fix.
4. **Evidence**: each item as a short product-level claim (what users see or can do, or what was checked) plus its backing: a command and its key output, or a file's absolute path and a one-line caption. Name anything NOT RUN.
