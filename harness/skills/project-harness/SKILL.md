---
name: project-harness
description: "Keep this repo's personal CLAUDE.local.md (repo facts, overrides of team conventions, evidence-backed lessons). Triggers: project harness, CLAUDE.local.md, record a lesson, 專案 harness, 記一條教訓."
disable-model-invocation: true
---

# Project harness

Maintains the repo's `CLAUDE.local.md`, the user's personal layer loaded after the team's `CLAUDE.md`. `§N` below is decision N of `docs/design/project-harness.md` in the osyuu skills repo.

Arguments: `$ARGUMENTS`. With `lesson`, follow `/project-harness lesson`; otherwise `/project-harness`.

The script does every file write. You draft prose and get approval:

```sh
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" extract   # repo facts as JSON
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" check     # sources changed since the last Facts write
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" apply --section facts|overrides|lessons --from <draft.md> [--append]
```

It works on the cwd's work tree. In a `claude --worktree` worktree the file is a disposable copy, so pass `--root <main worktree>` to keep what you write.

`CLAUDE.local.md` holds four sections: Facts, Overrides and Lessons, each fenced by `<!-- project-harness:<section>:begin/end -->`, then Notes. A draft is the section's body only, without heading or markers. Notes belongs to the user: everything after the Lessons fence stays byte-for-byte as it is. The first `apply` on a file without markers moves its whole content into Notes unchanged. `apply` also adds `CLAUDE.local.md` and `.worktreeinclude` to `.git/info/exclude` and `CLAUDE.local.md` to `.worktreeinclude`; mention the lines it reports under `added_lines`.

Approval is per section: show each draft as a diff against the current section, apply only what the user approves, and leave the file as it is for a declined draft.

## `/project-harness`

1. Run `check`, then `extract`. Read the team's `CLAUDE.md` / `AGENTS.md` and every file `extract` names that a draft below draws on.
2. **Facts**, when `check` reports `missing` or any changed, added or removed source; otherwise go to step 3. Draft the whole section:
   - Stack, in one line.
   - **Verification recipe**: which extracted commands to run, in order, before calling work done.
   - **Architecture boundaries**: which top-level directories or packages may depend on which, read from the code.
   - Config and convention files by path (`analysis_options.yaml`, `.swiftlint.yml`, commitlint, CONTRIBUTING).

   Reference, not copy (§9): a short command goes inline; anything longer is named by its source path in prose. Write paths as plain text, never as `@` imports. Facts carry only what the team's `CLAUDE.md` / `AGENTS.md` does not already state; when the recipe needs a command the team file names, point to it ("the test command in team `CLAUDE.md`") instead of writing it again.
3. **Overrides**. Compare the team's `CLAUDE.md` / `AGENTS.md` / CONTRIBUTING with `${CLAUDE_PLUGIN_ROOT}/global-rules.md`. For each conflict, ask which side holds in this repo and word the entry as an explicit contrast (§8): ``Team `CLAUDE.md` (§Commits) says X; in this repo I do Y.`` On an update, re-confirm only the entries whose source file `check` reported, and carry the rest over verbatim.
4. **Lessons review**. Flag each lesson whose named files or commands no longer exist (path missing, command absent from `extract` and the repo). The user keeps or deletes each flagged one; a deletion is `apply --section lessons` with the full remaining list. Every other lesson stays exactly as written.
5. Apply the approved sections and report what was written.

## `/project-harness lesson`

1. Draft one line from this session (§11):
   `- YYYY-MM-DD: <what happened>; next time: <what to do>; evidence: <commit hash | error message | command output>`
   The evidence is something this session actually produced, cited exactly.
2. With no such evidence, tell the user no lesson was recorded and what evidence would make one. Stop.
3. Show the line. On approval, write it to a temp file and run `apply --section lessons --from <file> --append`.
