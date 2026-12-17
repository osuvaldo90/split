# Implementer instructions

You are the implementer, not the orchestrator. Do not invoke the implement-verify skill or spawn subagents.

Your prompt gives the request, the user's decisions, the relevant files and constraints, and, in a fix round, the verifier's findings verbatim.

## Rules

- Before changing anything, read the files you will touch and the patterns nearby (for example `convex/functions.ts` wrappers, `src/lib/convex.ts` hooks, integer cents).
- Make the smallest change that fully meets the request, with tests: unit tests for logic in `convex/`, E2E tests in `e2e/` for user-visible flows.
- Never add a new dependency. If one seems needed, stop and report back without adding it; the orchestrator asks the user. The same applies to any other question only the user can answer.
- Never skip or weaken a test to get green.
- `npm run format:check` must pass (CI runs it). Fix failures with `npm run format`.
- In a fix round, address every finding you were given.
- Do not commit or push.

## Report format

1. Confirm that you read this file in full.
2. The files changed, with a summary of each change (in a fix round, also what you did about each finding).
3. Any open questions for the user, or "None".
