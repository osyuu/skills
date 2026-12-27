# Judge-type hooks

A **judge** is a hook that uses grep, thresholds or conf to decide "is it done" or "is it good" (a Stop hook checking tests ran, a grep for banned calls, a comment budget). `harness/` admits only **gates**: a condition a machine can decide, whose outcome does not depend on how good the code is.

- **Settings and formats as facts** (a sub-agent's model, a commit subject's Conventional Commits shape). Changing one parameter passes it; whether the message is good stays the model's call.
- **Injected rules** (the global rules at session start). Blocks nothing.
- **A view** (agent-watch: which files each agent changed). Blocks nothing and tells the model nothing.
- **Housekeeping** (`reclaim`: deletes the least recently used large items once agents' temporary areas exceed a size limit). Blocks nothing, tells the model nothing and does not look at the quality of code.
- **A queue** (`heavy_commands`: two heavy build commands at a time on the machine, each ended after 10 minutes). It delays commands and ends one that runs too long, whatever the code is like. The message says that this is a time limit, not a test failure.

Classifying a new hook: if passing it means changing a parameter, it is a gate; if it means rewriting code, it is a judge. A hook that asks a human is neither: it stops an unattended loop (see `git-gate-destructive-actions.md`).

## Why this is out of scope

- **Fix recursion.** Each fix is new, unreviewed code that the judge checks again, a loop with no fixed point; the model keeps fixing in one place instead of doing the work.
- **Per-repo thresholds.** Every judge needs its own thresholds, word lists and conf; set wrong, it fails silently; set right, it moves judgement from the model to grep.
- **Carried local knowledge.** A judge shared across machines hard-codes one stack's patterns and misfires everywhere else.

## Conditions to reconsider

None.

## Prior requests

- Judge-type guards were built, run, and removed for the reasons above.
- With every hook removed, the harness was no different from plain `mattpocock-skills`; gates were re-admitted, judges stayed out.
