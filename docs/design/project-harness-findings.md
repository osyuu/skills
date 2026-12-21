# Project harness: findings to fix

From `/pstack:interrogate` (two reviewers, every finding rerun by the coordinator) and a field test in a throwaway Flutter repo, 2026-12-21, against `1fe8a8e` plus the uncommitted SKILL.md edit. Contract: `project-harness.md`.

Delete each entry when its fix lands; delete the file when empty.

## Script

1. **CRLF in Notes becomes LF** (Decisions 7, 12). `printf 'line one\r\nline two\r\n' > CLAUDE.local.md`, then `apply --section facts` leaves `line one\nline two\n` in Notes; a later apply on a managed file does the same to CRLF lines appended by hand. Cause: text-mode `read_text` / write translate newlines. Notes must stay byte-identical.
2. **Non-UTF-8 handwritten file crashes `apply`** (Decision 12). `printf 'caf\xe9 note\n' > CLAUDE.local.md`, then `apply` prints an uncaught `UnicodeDecodeError` traceback. The file is untouched. Shares a root with 1: the script assumes UTF-8 text. Required: adopt the bytes into Notes unchanged, or exit with a one-line error.
3. **A symlinked `CLAUDE.local.md` is replaced by a regular file** (Decision 12, in spirit). `os.replace` in `write_atomic` swaps the link for a file; the link target is never updated again. Required: write through to the target.
4. **`--root` works only before the subcommand.** `apply --root X ...` fails with `unrecognized arguments`; SKILL.md tells the model to pass `--root` in a worktree without saying where.
5. **A lesson quoting this script's own error is refused** (Decision 11). The marker check matches the substring `project-harness:`, not the `<!-- project-harness:` comment form, so evidence that quotes the script's error message is rejected.

## Skill

6. **Overrides cannot loosen the commit gate.** In the field test the user chose the team's `TODO-7 add toggle` format; the osyuu-harness gate refused that commit. Fix per Decision 15 (`osyuu.commitPattern`), which touches `harness/hooks/git_gate.py`, its docstring, the README hook table, and SKILL.md's Overrides step.
7. **Lessons are not checked for layer.** The field-test lesson ("Very Good CLI 1.2.0 is too old on this machine") is a machine fact, not a repo fact, yet would be written into the repo's file. SKILL.md should tell the model to decline lessons that are about the machine or the global rules, and say where they belong instead.
8. **Draft files left in `/tmp`.** The skill wrote drafts to `/tmp/ph-harness/` and left them. Drafts should go to a `mktemp` path that is removed after `apply`, or through `--from -` (stdin).

## Not covered by either pass

- `claude --worktree` copying `CLAUDE.local.md` end to end with the skill (mechanism verified separately).
- Declining a draft in an interactive session.
- `EnterWorktree`.
