# Shift left in the agent workflow

Status: decided 2026-12-23, in effect. Decision 4 was revised on 2026-12-25.

## Goal

Find mistakes earlier in agent development: before code is written where possible, and by a check instead of a review when a mistake has already repeated. The idea is borrowed from DevOps, not its CI pipeline.

## What covers what

| When | Covered by |
|---|---|
| Before code | the requirements stage: read the code, settle the decisions **and the edge cases (decision 4)**, write the spec |
| While coding | `poteto-mode`: data shape first, small verified units |
| After coding | `converge`: `/code-review` each round, `interrogate` at the end |
| After a mistake repeats | `correct`, which only the user can start: **decision 1** |

## Decisions

1. **Suggest `/pstack:correct` the second time a kind of mistake appears.** The same threshold the skill uses. The first occurrence is often only in the git log or a saved findings file, so the agent looks there. It only suggests the skill, because `correct` edits existing code and its result needs a review.
2. **Team repos: checks stay on this machine** (a git hook or an untracked script) until the user decides to propose them. `correct` otherwise edits CI and shared agent files, which changes other people's work.
3. **Place a check before the point where a mistake spreads.** Where a push is a release, as in this repo, that is before the commit; CI would report too late. Where changes go through a PR, CI is early enough.
4. **Edge cases are settled before code, without a failure table.** Until 2026-12-25 this stage got nothing new: it was taken to cover them already, so the only rule added was decision 1, which acts after a mistake has happened twice. A ProtoPick feature then showed the gap; the evidence, and how to tell whether the new rule works, are in `.out-of-scope/failure-table.md`. The table itself stays rejected. Replayed on five past bugs, specs written under the existing rules already named the state that broke in 9 of 10 runs, and the table added nothing measurable (`shift-left-replay.md`, `.out-of-scope/failure-table.md`).
5. **Placement**: additions to `harness/global-rules.md` § Workflow. No new skill and no hook. Since 2026-12-29 decision 4 lives in the `requirements` skill, see `rules-inventory.md`.

## Evidence for decision 1

- `install.sh` needed a separate `set -e` guard in three steps, two of them after the step had aborted, and a fourth case was still open. Removing `set -e` ended the class.
- The first `correct` run here also broke `project-harness` in repos holding a symlinked directory; `interrogate` found it (`repo-lint-findings.md`, finding 1). Hence the review after it.

## Known limit

Nothing enforces decision 1; in 1 of 3 probes, before the wording named where to look, the agent missed the first occurrence.
