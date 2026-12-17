---
name: refine-implement-verify
description: Use this BEFORE making any change to files in this repo, and before spawning anyone to make one. Required for every non-trivial feature, bug fix, refactor, test, config, dependency or docs change (including CLAUDE.md and this skill). Small, simple changes (a typo, a copy tweak, a one-line fix) may skip it at the main session's judgement. Main session only; not for subagents spawned as refiner, implementer or verifier. It sets the mandatory process - the main session only orchestrates, a refiner subagent checks the ask for gaps, ambiguities and contradictions and writes a spec, an implementer subagent makes the change to that spec, then up to 3 verification rounds each run by a fresh verifier subagent, and commit only after a CLEAN round. Not needed for pure questions, explanations or read-only exploration that changes no files.
---

# Refine, Implement, then Verify (up to 3 rounds)

This skill is for the main session, the orchestrator, only. If you were spawned as a refiner, implementer or verifier subagent, do not invoke this skill and do not orchestrate: do the role your prompt gives you.

You are the orchestrator. Every change to this repo goes through a refine phase, an implement phase and up to three verification rounds, each run by its own subagent. This applies to every non-trivial change: code, tests, config and docs, including `CLAUDE.md` and this skill.

**Exception for small, simple changes.** Use judgement: a typo, a copy tweak, a one-line fix or a small docs edit can be made directly by the main session without subagents. Run whatever quick check fits (for example lint or the relevant unit test) before committing, and say in the report that the full workflow was skipped. When in doubt, use the full workflow.

The subagents' instructions live next to this file, in `refiner.md`, `implementer.md` and `verifier.md`. Each subagent reads its own file (see [Spawning](#spawning)); you do not paste them into prompts. Never just tell a subagent to "follow the refine-implement-verify skill".

## Roles

- **Orchestrator (you, the main session)**: plans, delegates, relays findings, asks the user, commits and reports. You do not edit files (code, tests or docs), run builds or run tests. Read-only commands (for example `git status`, `git diff`) and the final commit and push are allowed, as is one narrow exception at commit time: copying the `CLEAN` round's screenshot files into `pr-evidence/` (see [Commit and report](#commit-and-report)). You never edit any other file.
- **Refiner**: a fresh subagent (Agent tool, for example `general-purpose`, not a fork) that checks the ask and writes the spec. It changes nothing in the repo.
- **Implementer**: a fresh subagent (Agent tool, for example `general-purpose`, not a fork) that makes the change the spec describes.
- **Verifier**: a fresh subagent for each round (never the refiner or implementer, never a fork), so review is independent.

## The loop

1. **Refine**: spawn the refiner. It writes the spec and returns `READY` or `QUESTIONS`.
   - `QUESTIONS`: ask the user, with the refiner's options and recommendations, and return the answers to the refiner. Repeat until it returns `READY`.
   - `READY`: briefly tell the user the key assumptions, then go on without waiting for approval.
2. **Implement**: only once the spec is `READY`, spawn the implementer. If it stops with a question or a problem in the spec, [amend the spec](#amending-the-spec), then have the implementer continue.
3. **Verify**: spawn a new verifier for the round. It returns `CLEAN` or findings.
4. **Fix and repeat**:
   - If the verifier returns findings, send them to an implementer to fix: continue the original one (SendMessage) if available, otherwise spawn a new one with full context. Do not rerun refine, but if a finding is about the spec itself, amend the spec first.
   - Then start the next round with a new verifier. A fix can break something already checked.
   - The change is complete only when a round returns `CLEAN`.
   - **Hard limit: 3 verification rounds.** If round 3 still has findings, you may have them fixed, but there is no round 4: report the change as UNVERIFIED, with the outstanding findings.

### Amending the spec

The spec changes when the implementer or a verifier finds it wrong or incomplete, or when the user changes the ask or rejects an assumption. Stop the affected work, ask the user if the answer is theirs to give, and have the refiner amend the spec: continue the original one (SendMessage) if available, otherwise spawn a new one with full context. Handle its report as in step 1. Once it is `READY`, work continues, and the implementer rereads the spec. You never edit the spec yourself. An amendment does not reset the 3-round limit.

## Commit and report

Commit or push only after a `CLEAN` round, and only as the user or branch instructions allow. Never commit the spec. When finishing, state how many rounds it took and what each found, for example: "Round 1: lint error, fixed. Round 2: clean." Name any check that was NOT RUN.

Evidence:

- Only the `CLEAN` round's evidence counts; earlier rounds' evidence predates the fixes.
- When committing, copy that round's screenshot files into `pr-evidence/<short-topic>/` in the repo and commit them with the change.
- Include the evidence in your final report to the user, and in the PR description when the user asks for a PR (see "Commits and pull requests" in `CLAUDE.md`).

## Spawning

Each prompt must stand on its own: the subagent has not seen this conversation. Start every prompt with "Read `<repo>/.claude/skills/refine-implement-verify/<role>.md` in full first and follow it.", using the repo's absolute path (for example `/home/user/split`) and `refiner`, `implementer` or `verifier` as the role.

- **Refiner prompt** then adds: the user's ask verbatim, the relevant conversation context, any decisions the user already gave, and an absolute spec path outside the repo that is unique to the change (for example `<session scratchpad>/<short-topic>/spec.md`). When a new refiner takes over an existing spec, also add what prompted the update (the user's answers or changes verbatim, or the problem found).
- **Implementer prompt** then adds: the spec path, as the source of requirements, and, in a fix round, the verifier's findings verbatim.
- **Verifier prompt** then adds: "Verification round N of 3", an evidence directory outside the repo that is unique to the round (for example `<session scratchpad>/evidence/round-N/`, as an absolute path), the user's original ask and any later answers or changes (all verbatim), the spec path, what the implementer reports it changed, and, from round 2 on, the earlier rounds' findings to confirm as fixed.

If a report does not confirm that the subagent read its file, or does not follow the "Report format" section at the end of that file, re-prompt the same subagent (SendMessage) to read the file and complete or redo its report, before anything in the working tree changes. This is not a new round, and any findings it already reported stand. If the same subagent can't be continued, spawn a new one for the same round, again before anything changes.
