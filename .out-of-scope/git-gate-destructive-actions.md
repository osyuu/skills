# Gating destructive git actions in a hook

`git_gate` would stop a force push, a remote ref deletion, `reset --hard`, `clean -f` or a tree-wide `checkout`/`restore`, either by asking the user or by denying the command.

## Why this is out of scope

- **`ask` stops an unattended loop.** In an interactive session a hook's `ask` normally waits for a human, even in auto mode, so one prompt can hold a loop overnight.
- **It fired on routine work.** Most matches were agents restoring files in side worktrees or clones, and no user rejection was found. Counts are in `docs/design/git-gate-autonomy.md`.
- **Auto mode already has these rules.** Its classifier sees the conversation and exempts agent-created worktrees. A regex over the command text does neither, and it also matches quoted text.
- **A `deny` version duplicates the classifier** and would refuse a force push the user asked for.

## Conditions to reconsider

- An agent destroys uncommitted work or remote history that auto mode let through.
- Loops routinely run under `bypassPermissions`, where the classifier does not run.

## Prior requests

- The gate asked before these actions until its prompts kept stopping loops the user had left running.
- Before that, an outside review asked it to catch more shell spellings of a force push (absolute git paths, variables, aliases). Declined: a regex is not a shell, and the gate guarded against accidents, not evasion.
