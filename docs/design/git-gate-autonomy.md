# git_gate without prompts

Status: decided and implemented 2026-12-23.

## Goal

An agent left alone on a long loop must not stop at a `git_gate` prompt. In an interactive session a hook's `ask` normally goes to the permission prompt and waits for a human, in auto mode too. The classifier does not answer it.

## Decisions

1. **`git_gate` stops checking destructive git actions, in every session.** Remove the `ask` path and everything only it uses: `GIT_ANYWHERE`, `ARG`, `SHORT`, `FORCE`, `DELETE`, `push_kind`, `classify`, the loop in `decide`, and the matching docstring paragraphs. No attended/unattended switch: no hook input field was found that tells them apart, and a manual switch gets forgotten.
2. **The commit format `deny` stays exactly as it is**, `osyuu.commitPattern` included. The agent reads the reason, rewrites the message and continues.
3. **Nothing replaces the removed check.** No `deny` version, no permission rules, no auto mode rule to compensate for it.

## Evidence

- **Replay of this machine's transcripts** through the old gate, 2026-12-08 to 2026-12-22 UTC, each tool call counted once by its first dated copy: 220 Bash commands would ask. 186 discard working-tree changes (155 of them `checkout .`), and 184 of those name a worktree, a side clone or a temporary directory in the command or its working directory. The other 34 match push rules: 7 changed a real remote (5 branch deletions, 2 force pushes), the rest were gate tests, local test remotes or quoted text. This applies one version of the rules to past commands, so it is not a count of prompts shown.
- **No user rejection was found.** Four matching commands were refused. Two were headless probes on 2026-12-21. The auto mode classifier refused the other two on 2026-12-08, both `git checkout -- .` followed by `git stash drop`, in clones; the default rule never exempts `stash drop`, so which part caused the refusal is unknown.
- **Two matching commands took about 14 hours to return**: a `checkout -- .` in a worktree, and a file write whose content quoted `git push`. The time includes the command's own run.
- **Auto mode already covers this.** Its default `soft_deny` rule "Irreversible Local Destruction" names `git clean -fd`, `git checkout -- .`, `git restore .` and `git reset --hard`, and exempts agent-created worktrees and scratch clones. "Git Destructive" covers force pushes, remote branch deletion and history rewrites that destroy someone else's work. Read them with `claude auto-mode defaults`.
- **Probes** (Claude Code 2.1.356, Sonnet, auto mode, hooks off, command read from a file, one run each): discards ran without a block in a new worktree (`checkout -- .`, `clean -fdq`) and in worktrees that existed before the session (one probe for each command). In a dirty main checkout the agent stopped by itself, so the classifier blocking there was not observed.

## Accepted costs

- Under `bypassPermissions` nothing stops these commands.
- The classifier can still pause a loop: per the docs, after 3 blocks in a row or 20 in total, auto mode goes back to prompting. In a terminal session the prompt after 3 in a row can block the action by itself after two minutes and let the agent continue; the next prompt in that run of blocks waits.

## Files to change

| File | Change |
|---|---|
| `harness/hooks/git_gate.py` | Decisions 1 and 2 |
| `README.md` | `git_gate` row: commit format only |
| `.claude-plugin/marketplace.json`, `harness/.claude-plugin/plugin.json` | Drop the destructive-command clause from the description |
| `bootstrap/README.md` | New-session check: a refused commit subject instead of the force-push prompt |
| `GLOSSARY.md` | **Gate**: passed by changing one parameter, no longer by asking a human |
| `.out-of-scope/judge-hooks.md` | Drop the "Unrecoverable actions" bullet and the "asking a human" half of the classification test |
| `.out-of-scope/git-gate-shell-spellings.md` | Delete; its subject is gone |
| `.out-of-scope/git-gate-destructive-actions.md` | New: rejects gating destructive git actions in a hook, pointing here for evidence. Reconsider when an agent actually destroys work or remote history that auto mode let through, or when loops routinely run under `bypassPermissions` |
| `.out-of-scope/stuck-detection.md` | Drop the claim that a hook returning `ask` would be a gate |
| `docs/design/project-harness.md` | Non-UTF-8 pattern criterion: drop the `ask` clause |
| `docs/design/paper-2609-patterns.md` | Item 1 and the `bypassPermissions` follow-up refer to the removed check; mark them superseded by this document |

## Verification

Pipe hook payloads into `git_gate.py`:

- Each formerly asking command (`git push --force`, `git push origin --delete x`, `git reset --hard`, `git clean -fd`, `git checkout -- .`, `git restore .`) produces no output.
- A bad commit subject is still denied and a good one passes, with and without `osyuu.commitPattern`.
- A command that combines a bad commit with a force push is still denied for the commit.
- The old and new gate return the same `deny` output for the `git commit` commands in the transcripts.

## Machine-local settings, handled separately

Two entries in the user's `~/.claude/settings.json` could also hold up a loop. They were fixed there on 2026-12-23 and are not part of this repo:

- `autoMode.environment` described a single project but applied to all; it is now `$defaults` plus the CLIs used on the machine and one entry that says it applies only to that project.
- `autoMode.soft_deny` listed `git push origin main*`; the entry was removed.
