# Judge-type hooks

A **judge** is a hook that uses grep, thresholds or conf to decide "is it done" or "is it good" (a Stop hook checking tests ran, a grep for banned calls, a comment budget). `harness/` admits only **gates**: a condition a machine can decide, whose outcome does not depend on how good the code is.

- **Unrecoverable actions** ask first (force push, remote ref deletion, `reset --hard`, etc.; a plain push is recoverable and passes; not what reflog recovers). Asking ends it.
- **Settings and formats as facts** (a sub-agent's model, a commit subject's Conventional Commits shape). Changing one parameter passes it; whether the message is good stays the model's call.
- **Injected rules** (the global rules at session start). Blocks nothing.
- **A view** (agent-watch: which files each agent changed). Blocks nothing and tells the model nothing.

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
