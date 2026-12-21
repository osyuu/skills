# A hook that asks when an agent repeats the same tool call

A PostToolUse hook would count consecutive identical tool calls and return `ask` past a threshold (OpenCode's doom-loop check). By the Glossary it would be a gate, not a judge; it is rejected on measurement.

## Why this is out of scope

- **No loop to catch.** A scan of this machine's transcripts (963 files, 60,005 tool calls, 2026-12-21) found no session repeating an identical call without progress.
- **The cost lands on normal work.** Runs of identical consecutive calls: 17 of length 3 or more, 5 of 5 or more, 3 of 8 or more. All 17 were legitimate: a stateful Unity screenshot stepper replayed with the same input, console polling while a log grew, and burst captures of an animation. A threshold of 3 would have interrupted each of them. Requiring identical results as well leaves one run of length 3, harmless polling.
- Claude Code has no native detector, so nothing upstream covers this either; the reason to skip it is the evidence, not overlap.

## Conditions to reconsider

A session actually sends the same call and gets the same result repeatedly without stopping on its own.

## Prior requests

- Proposed from the arXiv 2609.00006 pattern review (`docs/design/paper-2609-patterns.md`), item 2.
