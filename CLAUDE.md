# skills

Osyuu's personal Claude Code marketplace. It holds only what its upstreams lack: requirements interviews come from `mattpocock-skills` (`grilling`), implementation from `pstack` (`poteto-mode`); their methodology is never copied here. The routing lives in `harness/global-rules.md` § Workflow. Rejected paths live in `.out-of-scope/`.

## New machine

Clone and run `sh bootstrap/install.sh`; details in `bootstrap/README.md`.
**The user's global rules live in `harness/global-rules.md`**, injected at session start by `session_context`; machines get them through the `osyuu` marketplace's `autoUpdate`, or at once by rerunning `bootstrap/install.sh`; only what is pushed reaches them. `~/.claude/CLAUDE.md` stays machine-local. Past the hook's 10,000-character cap the rules are cut short.

## Hooks

Terms are defined in `GLOSSARY.md`. **A hook is a gate, never a judge**: before adding or changing a hook, read `.out-of-scope/judge-hooks.md`.

## Adding to `harness/`

**Before adding a rule, skill or hook under `harness/`: ablation.** Name one existing piece that may no longer change behavior, and offer to test it by running the same task with and without it. Never test pieces that guard against data loss or unapproved pushes this way.

## Environment facts (findable, but expensive)

- **Changes apply only to new sessions**: a skill's full text is pulled into the conversation when invoked and never refreshed.
- **Third-party marketplaces update on their own only with `autoUpdate` on**, which `bootstrap/install.sh` sets: up to ten minutes after the first message of an interactive session. Updates track git HEAD, not `metadata.version`.
- **`claude plugin marketplace add` on an already-registered marketplace rewrites its settings entry and drops `autoUpdate`**; `install.sh` skips registered ones for that reason.
- **`harness/.claude-plugin/plugin.json` declares no `version`** on purpose: with one declared, the install cache is keyed by it (`cache/osyuu/osyuu-harness/<version>/`), and whether an unbumped version still updates is unverified. Without it, updates track the commit.

## Enforced rules

Mistakes made here more than once, each with what stops it. Before committing, run `uv run --script scripts/check.py`. There is no CI: a push to `main` already reaches every machine, so a check after it is too late. It lints files; it is not a test suite (`.out-of-scope/harness-tests.md`) and never a hook.

| Rule | Enforced by |
|---|---|
| Files under `harness/` name no path from the repo root: only `harness/` ships | `check.py` `shipped_pointers` |
| Paths and links in the guides exist | `check.py` `guide_pointers` |
| A plugin in this repo is described only in its own `plugin.json` | `check.py` `one_description` |
| Commit types are listed only in `git_gate.py`; the global rules carry `{{commit_types}}` | `session_context` fills it in |
| Python in `harness/` and `bootstrap/` reads subprocess output as bytes | `check.py` `subprocess_text` |
| A failed step in `install.sh` costs only that step | no `set -e` in the script |
