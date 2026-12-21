# Project harness

Status: decided in grilling, 2026-12-21. Implemented in `harness/skills/project-harness/`.

## Problem

The global rules now hold only durable personal principles, shared by every machine. Each repo still needs its own layer: build and test commands, how to verify, architecture boundaries, where the user departs from the team's conventions, pitfalls that actually happened. Today that layer is missing or handwritten, so the model rediscovers it each session, handwritten notes go stale, and a pitfall lives only in the session that hit it.

`rules-inventory.md` (Layer column) shows this layer cannot be filled by moving rules out of `global-rules.md`: its content comes from each repo.

## Goal

A skill that runs on any machine and any repo and keeps a personal `CLAUDE.local.md`: generate it from the repo's facts, update it when they change without touching handwritten content, and record evidence-backed lessons on request.

## Non-goals

- Editing the global rules or the team's `CLAUDE.md`.
- Judging code quality (`.out-of-scope/judge-hooks.md`).
- Any hook. Staleness is checked only when the skill runs.
- Mining lessons from session transcripts.
- Measuring whether the output helps: that is a later extension of the A/B eval (`rules-ab-eval.md`).

## Facts this design rests on

From code.claude.com docs (memory, worktrees, hooks pages), checked 2026-12-21:

- `CLAUDE.local.md` at the repo root is current, loads after `CLAUDE.md`, and the two are concatenated. Nothing overrides; conflict resolution is undefined.
- `@path` imports work, relative to the importing file, four hops deep, and load the whole file.
- `CLAUDE.local.md` is not gitignored automatically.
- `.worktreeinclude` (gitignore syntax, repo root) copies files that match it and are ignored by git into worktrees Claude Code creates with git, `--worktree` and subagent worktrees named explicitly. A `WorktreeCreate` hook disables it.
- A subagent in a worktree uses the main conversation's instruction files.
- Block-level HTML comments are stripped from `CLAUDE.md` files before injection; for `CLAUDE.local.md` this is implied ("treated the same way"), not stated.
- By default `AGENTS.md` is read only when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists. The `claude-md-and-agents-md` project-instructions setting reads both; a `CLAUDE.md` can also `@AGENTS.md` it.

## Decisions

1. **Form and home**: one skill, `harness/skills/project-harness/`, shipped with osyuu-harness. The plugin's description changes from hooks-only to hooks plus skills.
2. **Entry points**: `/project-harness` generates on first run and updates after; `/project-harness lesson` records a lesson.
3. **Two stages**: a deterministic extraction script emits JSON facts; the model reads them, adds what needs judgement, and writes the file.
4. **Script**: single-file Python with PEP 723 metadata, run with `uv run`. v1 extracts:
   - Stack: `pubspec.yaml`, `Package.swift`, `*.xcodeproj`, `.fvmrc`; presence only for `package.json`, `pyproject.toml`.
   - Commands: `Makefile` targets, melos and `pubspec.yaml` scripts, CI workflow `run` steps.
   - Config: `analysis_options.yaml`, `.swiftlint.yml`, presence of commitlint config and `CONTRIBUTING`.
   - Layout: top-level directories; presence of `CLAUDE.md` / `AGENTS.md`.
   - A hash of every source file it read.
5. **Model's share**: the verification recipe (which extracted commands to run before calling work done), architecture boundaries, and override proposals. All are drafts shown as a diff; nothing is written without the user's approval.
6. **Override detection**: the skill compares the team's `CLAUDE.md` / `CONTRIBUTING` against the plugin's `global-rules.md` directly. No separate list of overridable rules.
7. **File structure**, four sections:

   | Section | Written by | On update |
   |---|---|---|
   | Facts | script + model | regenerated whole |
   | Overrides | model proposes, user approves | only changed entries, each approved |
   | Lessons | user-triggered | untouched, except flagged for review (decision 11) |
   | Notes | the user | never touched |

   Tool-managed regions are fenced by block-level HTML comment markers; the source hashes live in a marker comment.
8. **Override wording**: an explicit contrast with its source, since nothing overrides automatically: ``Team `CLAUDE.md` (§Commits) says X; in this repo I do Y.``
9. **Reference, not copy**: short commands are written inline; everything else points to its source by path in prose. No `@` imports of repo files, except the one in decision 16. A fact is not repeated when a team instruction file that is loaded already states it: `CLAUDE.md` and `.claude/CLAUDE.md` always count; `AGENTS.md` counts only when it is loaded (decision 16, or an `@AGENTS.md` import in a team `CLAUDE.md`). An `AGENTS.md` that is not loaded is a source for Facts like any other file.
10. **Staleness**: on each run, compare stored hashes with current ones; re-extract what changed and re-confirm the overrides it touches.
11. **Lessons**: one line each with date, what happened, what to do next time, and evidence (commit hash, error message or command output). No evidence, no lesson. The model drafts from the current session; the user approves. No cap. On update, the model flags lessons whose files or commands no longer exist; the user keeps or deletes them.
12. **Existing handwritten file**: on first run, its whole content moves into Notes unchanged, then markers and the other sections are added.
13. **Git exclusion**: add `CLAUDE.local.md` and `.worktreeinclude` to `.git/info/exclude` if absent. Never edit the team's `.gitignore`.
14. **Worktrees**: create or update `.worktreeinclude` with a `CLAUDE.local.md` line. Manual `git worktree add` is not covered; the A/B tool copies the file itself, since there it is a variable.
15. **Commit format per repo**: `CLAUDE.local.md` cannot loosen the commit gate, since the gate is a hook. `harness/hooks/git_gate.py` reads `git config --local osyuu.commitPattern`: when set, a subject must match that regex instead of Conventional Commits; when unset, behaviour is unchanged. When the user picks the team's commit format in Overrides, the skill proposes the pattern (e.g. `^[A-Z][A-Z0-9]+-[0-9]+ ` for `TODO-12 add filter`) and, on approval, sets it with `git config --local`; the override entry names the key. `.git/config` is per clone, like `CLAUDE.local.md`.
    **When the target repo is uncertain** (any directory change the gate cannot resolve from literal text: a non-literal or flagged `cd`, `cd -`, `pushd`, a subshell, `GIT_DIR`, `--git-dir`), the subject passes if it matches Conventional Commits or the pattern of any candidate repo (the hook cwd, every `cd` / `-C` / `GIT_DIR` / `--git-dir` target the gate can read). The gate never denies on a guessed repo, so it never refuses what the pre-pattern gate allowed. An unreadable pattern value (not UTF-8) is refused like an invalid regex.
16. **Keep `AGENTS.md` loaded**: creating `CLAUDE.local.md` turns off Claude Code's default reading of `AGENTS.md`, so in a repo with `AGENTS.md` and neither `CLAUDE.md` nor `.claude/CLAUDE.md`, the file starts with `@AGENTS.md` inside its own fence (`<!-- project-harness:imports:begin/end -->`), before Facts. The script decides and writes it on every `apply`, whatever the section, and removes the line once that condition no longer holds; the model never drafts it, and no approval is asked, since it only restores what Claude Code loaded before the file existed. A file from before this decision gets the fence on its next `apply`. `extract` reports which team instruction files are loaded, so the Facts draft can apply decision 9.

## Rejected alternatives

- **Overrides only, gate unchanged**: the gate still refuses the team's format, so the override is unenforceable.
- **Uncertain target: skip the check**: looser than the pre-pattern gate, which refused a bad subject after `cd X &&`.
- **Uncertain target: Conventional Commits only**: team-format commits still refused in pattern repos whenever the command changes directory.
- **Gate skips repos with a commitlint config**: a team format often has no commitlint config.

- **A separate plugin**: cleaner split, but one more install and a `bootstrap/install.sh` change.
- **Model reads the whole repo unaided**: less stable than a script for facts a script can read.
- **Writing to the team's `CLAUDE.md`**: the user's departures are personal.
- **`@` imports of repo files**: each session loads the whole file. `@AGENTS.md` (decision 16) is the exception: without `CLAUDE.local.md` Claude Code would load it whole anyway.
- **Ask the user to turn on `claude-md-and-agents-md`** (instead of decision 16): a setting outside the repo that the skill can neither apply nor detect, so Facts could not know whether `AGENTS.md` is loaded.
- **`@AGENTS.md` drafted by the model inside Facts**: depends on the model remembering it, and refreshes only when Facts are regenerated.
- **SessionStart staleness hook**: a cost on every session for a check that matters only when updating.
- **Home-directory file plus `@~/` import** (the docs' worktree advice): `CLAUDE.local.md` itself is still absent from new worktrees, and the import triggers an approval dialog.
- **`WorktreeCreate` hook**: replaces git's worktree creation wholesale and disables `.worktreeinclude`.
- **Mining lessons from transcripts**: see `.out-of-scope/transcript-lesson-mining.md`.

## Verified assumptions

- A file excluded only through `.git/info/exclude` and listed in `.worktreeinclude` is copied into a `claude --worktree` worktree.
- Block-level HTML comments in `CLAUDE.local.md` are stripped before injection: the model saw the file's visible lines and `CLAUDE.md`, but not a token placed in a comment.
- `CLAUDE.local.md` turns off `AGENTS.md`, and `@AGENTS.md` in it brings `AGENTS.md` back (`claude -p`, haiku, repos under `~/`, 2026-12-21): `AGENTS.md` alone loaded; `AGENTS.md` plus `CLAUDE.local.md` loaded only the local file; adding `@AGENTS.md` to the local file loaded both. The same held for a file the script wrote, with the import between the imports fence's comment lines.

## Unverified assumptions

- `EnterWorktree` honours `.worktreeinclude` (docs do not name it).
- `claude --worktree` copies `CLAUDE.local.md` end to end with the skill running (the mechanism alone is verified above).
- An `@AGENTS.md` import of a file inside the repo shows no approval dialog in an interactive session (the docs name the dialog for external imports; only headless runs so far).
- Declining a draft in an interactive session leaves the file unchanged (headless runs only so far).
- A catastrophic-backtracking `osyuu.commitPattern` (e.g. `^(a+)+$`) could hang the commit gate; no `timeout` was available to measure it.

## Acceptance

- Given a repo with no `CLAUDE.local.md`, when `/project-harness` runs and the user approves, then `CLAUDE.local.md` exists with the four sections, and `.git/info/exclude` lists it and `.worktreeinclude`.
- Given a handwritten `CLAUDE.local.md`, when the skill runs the first time, then its original content appears unchanged in Notes.
- Given a second run with no source file changed, then the file is byte-identical.
- Given a changed `pubspec.yaml`, when the skill runs, then Facts reflect it and Notes and Lessons are byte-identical.
- Given content written in Notes by hand, after any run it is unchanged.
- Given a team `CLAUDE.md` that states the test command, then Facts do not repeat it.
- Given the user declines a draft, then the file on disk is unchanged.
- Given `/project-harness lesson` with no evidence available, then no lesson is written.
- Given `claude --worktree`, then the new worktree contains `CLAUDE.local.md`.
- Given any run, then the team's `CLAUDE.md` and `.gitignore` are unchanged.
- Given a repo with `AGENTS.md` and no `CLAUDE.md` or `.claude/CLAUDE.md`, after any `apply` `CLAUDE.local.md` begins with the imports fence holding `@AGENTS.md`, and a session in that repo has both files in context.
- Given the team then adds a `CLAUDE.md`, the next `apply` removes the imports fence's line, and Notes, Overrides and Lessons are byte-identical.
- Given a repo with `CLAUDE.md` and `AGENTS.md` and no `@AGENTS.md` import in `CLAUDE.md`, then Facts do not skip a fact because only `AGENTS.md` states it.
- Given the script on a repo with none of the v1 files, then it emits valid JSON listing what it found (possibly nothing) and exits 0.
- Given `osyuu.commitPattern` unset, then the gate accepts and refuses exactly what it does today.
- Given `osyuu.commitPattern` set to `^[A-Z][A-Z0-9]+-[0-9]+ `, then `TODO-7 add toggle` passes the gate and `add toggle` is refused with a message naming the pattern.
- Given the user picks the team format in Overrides and approves, then `git config --local osyuu.commitPattern` is set and the override entry names it.
- Given a command whose target repo the gate cannot resolve, then a subject that the pre-pattern gate allowed is still allowed, and a subject matching a candidate repo's pattern is allowed.
- Given a non-UTF-8 `osyuu.commitPattern`, then the gate exits 0, refuses the commit naming the problem, and still returns every other verdict in the command (e.g. a force-push `ask`).
