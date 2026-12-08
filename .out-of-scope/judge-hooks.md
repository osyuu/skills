# Judge-type hooks

A **judge** is a hook that uses grep, thresholds or conf to decide "is it done" or "is it good" (a Stop hook checking tests ran, a grep for banned calls, a comment budget). `harness/` admits only **gates**: a condition a machine can decide, whose outcome does not depend on how good the code is.

- **Hard-to-undo actions** ask first (`git push`, `reset --hard`, etc.). Asking ends it.
- **Settings as facts** (a sub-agent's model). Changing one parameter passes it.
- **Injected facts** (git state at session start). Blocks nothing.

Classifying a new hook: if passing it means changing a parameter or asking a human, it is a gate; if it means rewriting code, it is a judge.

## Why this is out of scope

- **Fix recursion.** Each fix is new, unreviewed code that the judge checks again, a loop with no fixed point; the model keeps fixing in one place instead of doing the work.
- **Per-repo thresholds.** Every judge needs its own thresholds, word lists and conf; set wrong, it fails silently; set right, it moves judgement from the model to grep.
- **Carried local knowledge.** A judge shared across machines hard-codes one stack's patterns and misfires everywhere else.

## Conditions to reconsider

None.

## Prior requests

- Judge-type guards were built, run, and removed for the reasons above.
- With every hook removed, the harness was no different from plain `mattpocock-skills`; gates were re-admitted, judges stayed out.
