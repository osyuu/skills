# Patterns from arXiv 2609.00006

Status: decided in grilling, 2026-12-21. Nothing here is implemented; each row says what happens next.

## Source

Barbaste et al., *Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents* (arXiv 2609.00006, July 2026): a source-code study of eleven coding harnesses that catalogs 29 recurring patterns. Of those, six could plausibly attach to `osyuu-harness`; this file records what happens to each.

## Filter

`osyuu-harness` is a plugin on top of Claude Code, so it reaches only what hooks, skills and SessionStart context can reach. Each candidate passes this filter first:

1. **Claude Code already does it natively**: not built here, and not an `.out-of-scope/` entry (it was never rejected, only unneeded). One line below.
2. **Native lacks it and a plugin surface can supply it**: decide between building now and waiting for a condition.
3. **Native lacks it and no plugin surface reaches it**: out of reach.

## Decisions

| # | Pattern | Outcome | Record |
|---|---|---|---|
| 1 | Syntax-aware command permissioning in `git_gate` | **Superseded 2026-12-23 by `git-gate-autonomy.md`**: `git_gate` no longer checks destructive actions. Originally: wait. The existing condition stands: an agent actually force-pushes or deletes a remote ref through a spelling the gate misses. Claude Code's native splitting of compound commands applies only to settings permission rules, not to hooks, and does not resolve variables, aliases or git config either, so it changes nothing here. | `.out-of-scope/git-gate-destructive-actions.md` |
| 2 | Stuck detection that asks | Rejected on measurement. | `.out-of-scope/stuck-detection.md` |
| 3 | Patch rules injected per model by `session_context` | Wait. SessionStart input carries a `model` field (absent after `/clear` or conversation recovery), but no data says any Patch rule matters for one model only. | `rules-ab-eval.md` § When to resume |
| 4 | Skills activated by file paths | Native: the skill `paths` frontmatter field. A choice for whoever writes a file-specific skill, not a harness decision. | This line |
| 5 | Agent-extracted memory behind a human-reviewed inbox | Rejected. | `.out-of-scope/transcript-lesson-mining.md` |
| 6 | Self-improving skill loop | Rejected. | `.out-of-scope/self-improving-skills.md` |

## Facts the decisions rest on

From code.claude.com docs (permissions, hooks, skills, memory pages), checked 2026-12-21:

- Bash permission rules split compound commands (`&&`, `;`, `|`, subshells, `$(...)`); rules still match command text, not the program behind another spelling.
- No built-in detection of repeated identical tool calls in an interactive session.
- Auto memory is written by the model during the session; no transcript extraction and no review step exist.
- `skill-creator` is a user-invoked official plugin; nothing generates skills from sessions automatically.

From this machine's transcripts (963 files, 60,005 tool calls, scanned 2026-12-21): no session repeated an identical call without making progress. Details in `.out-of-scope/stuck-detection.md`.

## Follow-ups outside this decision

Found while checking facts; each gets its own requirements pass.

- **`AGENTS.md` is dropped once `CLAUDE.local.md` exists.** By default Claude Code reads `AGENTS.md` only when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists. `/project-harness` always creates `CLAUDE.local.md`, and its Facts skip what the team's `AGENTS.md` states, so in an `AGENTS.md`-only repo those facts leave the context. The docs name two fixes: the `claude-md-and-agents-md` project-instructions setting, or `@AGENTS.md` in a `CLAUDE.md`. **Decided 2026-12-21**: `project-harness.md` decision 16 (`@AGENTS.md` in `CLAUDE.local.md`, written by the script) and decision 9 (Facts skip only what loaded files state). Implemented in `harness/skills/project-harness/`.
- **A hook `ask` under `bypassPermissions` is undocumented.** Hook `deny` holds in every mode; whether `git_gate`'s `ask` (force push, `reset --hard`, …) still prompts in bypass mode is not stated. First test it in a throwaway repo with no remote; if it is auto-approved, consider native ask rules in `bootstrap/settings.fragment.json`, which the docs list among actions no mode auto-approves. **Tested 2026-12-21: not auto-approved, so no change.** In a throwaway repo with no remote, `claude -p` (haiku, `--allowedTools "Bash(git reset:*)"`) was asked to run `git reset --hard HEAD~1`: in `default` and in `bypassPermissions` mode the hook's `ask` stopped it and the commit count stayed at 2. Control: `touch` (not allowlisted, not gated) ran only under `bypassPermissions`, so bypass was active. Headless only; an interactive session showing the prompt is not observed. **Superseded 2026-12-23**: `git_gate` no longer returns `ask`; see `git-gate-autonomy.md`.
