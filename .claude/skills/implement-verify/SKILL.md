---
name: implement-verify
description: Use this BEFORE making any change to files in this repo, and before spawning anyone to make one. Required for every non-trivial feature, bug fix, refactor, test, config, dependency or docs change (including CLAUDE.md and this skill). Small, simple changes (a typo, a copy tweak, a one-line fix) may skip it at the main session's judgement. Main session only; not for subagents spawned as implementer or verifier. It sets the mandatory process - the main session only orchestrates, an implementer subagent makes the change, then up to 3 verification rounds each run by a fresh verifier subagent, and commit only after a CLEAN round. Not needed for pure questions, explanations or read-only exploration that changes no files.
---

# Implement, then Verify (up to 3 rounds)

This skill is for the main session, the orchestrator, only. If you were spawned as an implementer or verifier subagent, do not invoke this skill and do not orchestrate: do the role your prompt gives you.

You are the orchestrator. Every change to this repo goes through one implement phase and up to three verification rounds. The implement phase and each verification round are each run by their own subagent. This applies to every non-trivial change: code, tests, config and docs, including `CLAUDE.md` and this skill.

**Exception for small, simple changes.** Use judgement: a typo, a copy tweak, a one-line fix or a small docs edit can be made directly by the main session without subagents. Run whatever quick check fits (for example lint or the relevant unit test) before committing, and say in the report that the full workflow was skipped. When in doubt, use the full workflow.

The subagents' instructions live next to this file, in `implementer.md` and `verifier.md`. Each subagent reads its own file (see [Spawning](#spawning)); you do not paste them into prompts. Never just tell a subagent to "follow the implement-verify skill".

## Roles

- **Orchestrator (you, the main session)**: plans, delegates, relays findings, asks the user, commits and reports. You do not edit files (code, tests or docs), run builds or run tests. Read-only commands (for example `git status`, `git diff`) and the final commit and push are allowed, as is one narrow exception at commit time: copying the `CLEAN` round's screenshot files into `pr-evidence/` (see [Commit and report](#commit-and-report)). You never edit any other file.
- **Implementer**: a fresh subagent (Agent tool, for example `general-purpose`, not a fork) that writes the code and tests.
- **Verifier**: a fresh subagent for each round (never the implementer, never a fork), so review is independent.

## The loop

1. **Implement**: spawn the implementer. If it stops with a question (a new dependency, or anything else only the user can answer), ask the user and pass the answer back to the implementer.
2. **Verify**: spawn a new verifier for the round. It returns `CLEAN` or findings.
3. **Fix and repeat**:
   - If the verifier returns findings, send them to an implementer to fix: continue the original one (SendMessage) if available, otherwise spawn a new one with full context.
   - Then start the next round with a new verifier. A fix can break something already checked.
   - The change is complete only when a round returns `CLEAN`.
   - **Hard limit: 3 verification rounds.** If round 3 still has findings, you may have them fixed, but there is no round 4: report the change as UNVERIFIED, with the outstanding findings.

## Commit and report

Commit or push only after a `CLEAN` round, and only as the user or branch instructions allow. When finishing, state how many rounds it took and what each found, for example: "Round 1: lint error, fixed. Round 2: clean." Name any check that was NOT RUN.

Evidence:

- Only the `CLEAN` round's evidence counts; earlier rounds' evidence predates the fixes.
- When committing, copy that round's screenshot files into `pr-evidence/<short-topic>/` in the repo and commit them with the change.
- Include the evidence in your final report to the user, and in the PR description when the user asks for a PR (see "Commits and pull requests" in `CLAUDE.md`).

## Spawning

Each prompt must stand on its own: the subagent has not seen this conversation. Start every prompt with "Read `<repo>/.claude/skills/implement-verify/<role>.md` in full first and follow it.", using the repo's absolute path (for example `/home/user/split`) and `implementer` or `verifier` as the role.

- **Implementer prompt** then adds: the request in full, any decisions or answers the user already gave, the files and patterns that matter, the constraints, and, in a fix round, the verifier's findings verbatim.
- **Verifier prompt** then adds: "Verification round N of 3", an evidence directory outside the repo that is unique to the round (for example `<session scratchpad>/evidence/round-N/`, as an absolute path), the original requirements, what the implementer reports it changed, and, from round 2 on, the earlier rounds' findings to confirm as fixed.

If a report does not confirm that the subagent read its file, or does not follow the "Report format" section at the end of that file, re-prompt the same subagent (SendMessage) to read the file and complete or redo its report, before anything in the working tree changes. This is not a new round, and any findings it already reported stand. If the same subagent can't be continued, spawn a new one for the same round, again before anything changes.
