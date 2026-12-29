---
name: refine-implement-verify
description: Use this BEFORE making any change to files in this repo, and before spawning anyone to make one. Required for every non-trivial feature, bug fix, refactor, test, config, dependency or docs change (including CLAUDE.md and this skill). Small, simple changes (a typo, a copy tweak, a one-line fix) may skip it at the main session's judgement. Main session only; not for verifier or helper subagents. The main session writes a spec and makes the change, a fresh verifier subagent checks it, and nothing is committed until the last check is CLEAN (3 checks at most). Not needed for questions, explanations or read-only exploration.
---

# Refine, Implement, then Verify

You are the main session. You refine the ask and make the change yourself, and a fresh subagent checks it. If you were spawned as a subagent, stop here and follow your prompt instead.

**Exception for small, simple changes.** You may make a typo fix, a copy tweak, a one-line fix or a small docs edit directly. Run a quick check that fits (for example the relevant unit test or `npm run format:check`), commit only as the user or branch instructions allow, and say in the report that the full workflow was skipped. When in doubt, use the full workflow.

## 1. Refine

Read the code and docs the ask touches. Look for gaps, ambiguities, and contradictions within the ask, with earlier decisions, or with the repo. Settle each one:

- **Assume** what the repo or a sensible convention can answer, and record the reason.
- **Ask the user** only when the answer is theirs to decide and would change the result. Give options and a recommendation.
- Always ask about a contradiction with something the user explicitly said.

Write a short spec outside the repo (for example `<session scratchpad>/<topic>/spec.md`) and never commit it. If the prompt already is a spec, check it and add only what is missing.

The spec holds the user's words verbatim (with later answers and changes), numbered requirements that can be tested and trace to those words, assumptions, and what is out of scope.

Once no question is open, tell the user the key assumptions and go on without waiting.

## 2. Implement

Subagents are optional, for parallel work or noisy output. Give a helper its task and these rules, which apply to all work on the change, fixes included:

- Make the smallest change that meets the spec, and stay in scope.
- Include tests: unit tests for logic in `convex/`, E2E tests in `e2e/` for user-visible flows.
- Never add a dependency without the user's yes.
- Never skip or weaken a test to get green.
- `npm run format:check` must pass (CI runs it). Fix failures with `npm run format`.
- If the spec turns out wrong or incomplete, stop and correct it before going on. A helper stops and reports back.

Also correct the spec when a finding is about it or the user changes the ask. In every case, ask the user first if the answer is theirs.

## 3. Verify

The first check is always a **full check** of the whole change, by a fresh verifier: a new subagent that is not a fork and did not help implement. It returns `CLEAN` or findings.

If there are findings, fix them and have the fix checked, until a check is `CLEAN` or you reach the limit below:

- **Fix check** (the default): covers only the fix. The same verifier can do it.
- **Full check** by a fresh verifier: when the fix changes money, claims, stored data, who may do what, or more than the findings needed, or when the spec was corrected since the last check.

**Three checks at most**, full and fix checks counted together. Nothing resets the count. If the third has findings, do not commit: report the change as UNVERIFIED with those findings, even if you fix them afterwards.

### The verifier's prompt

The verifier has not seen this conversation. Start with "Read `<repo>/.claude/skills/refine-implement-verify/verifier.md` in full first and follow it.", with the repo's absolute path. Then give:

- "Check N of 3", and whether it is a full check or a fix check
- the user's ask and any later answers or changes, verbatim
- the spec's path, and what you changed (it reads the diff itself)
- an absolute evidence directory outside the repo, new for each check (for example `<session scratchpad>/<topic>/check-N/`)
- after a fix: the earlier findings, and which files and lines the fix changed, apart from the rest of the diff

When the same verifier does a fix check, send it only what is new. If a report does not confirm reading `verifier.md` or does not follow its report format, have the same verifier complete it, or a fresh one if it is gone, before you change anything. That is not a new check.

## 4. Commit and report

Commit or push only when the last check is `CLEAN` and nothing has changed since, and only as the user or branch instructions allow.

**Evidence** is the full check's, minus anything a later fix made out of date, plus the fix checks' own. When committing, copy its screenshots into `pr-evidence/<topic>/` and commit them with the change. This is the only edit allowed after the last check. Include the evidence in your report, and in the PR if there is one (see "Commits and pull requests" in `CLAUDE.md`).

**Report** each check in order: its kind, what it found, and anything NOT RUN. For a docs-only change, say that code checks were skipped. For example: "Check 1 (full): empty name accepted, fixed. Check 2 (fix): clean. E2E NOT RUN: no browser."
