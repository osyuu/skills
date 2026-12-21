# project-harness: interrogate findings (decisions 9, 16)

Scope: uncommitted changes to `harness/skills/project-harness/` (project_harness.py, SKILL.md), 2026-12-21. Adversaries: opus medium, parent model; the fable seat was refused by the sub-agent model cap hook.

## Finding 1: `@AGENTS.md` inside a fenced code block or HTML comment counts as loaded

`agent_docs()` matches the import with a token regex over the raw text of `CLAUDE.md`. Claude Code does not import from a fenced code block or a block HTML comment, so `AGENTS.md` is reported `loaded: true` while it is not in context, and the Facts draft skips facts only it states (decision 9; Acceptance "Facts do not skip a fact because only `AGENTS.md` states it").

Repro (repos under `~/`, each with `AGENTS.md` = `The secret word is ZEBRA-<case>.` and `CLAUDE.md` = `# team`, `The team word is OAK-<case>.`, then the body):

| Case | `CLAUDE.md` body | `extract` agent_docs AGENTS.md | live `claude -p` (haiku, no tools) |
|---|---|---|---|
| fenced | ```` ``` ```` / `@AGENTS.md` / ```` ``` ```` | `loaded: True` | OAK only |
| comment | `<!--` / `@AGENTS.md` / `-->` | `loaded: True` | OAK only |
| real (control) | `@AGENTS.md` | `loaded: True` | OAK and ZEBRA |

**Fixed** (uncommitted): `import_text()` strips HTML comments (an unclosed `<!--` runs to end of file), fenced and indented code blocks before the token search. Live sessions also skipped the import in a `~~~` fence, an indented block, an inline comment and an unclosed comment; each is a case in the check script.

Required: `loaded: False` in the fenced and comment cases. Suggested by both adversaries: strip fenced code blocks and HTML comments before the token search, and update the docstring's list of misses.

## Verified correct

Fence written at the top in an `AGENTS.md`-only repo; repeat apply `written: false`; adding `CLAUDE.md` removes only the import line; removing it restores the file byte-identically; legacy managed file and CRLF Notes keep their bytes; live session loads `AGENTS.md` through the fenced import.
