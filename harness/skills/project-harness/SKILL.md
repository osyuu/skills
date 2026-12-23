---
name: project-harness
description: "Keep this repo's personal CLAUDE.local.md (repo facts, overrides of team conventions, evidence-backed lessons). Triggers: project harness, CLAUDE.local.md, record a lesson, 專案 harness, 記一條教訓."
disable-model-invocation: true
---

# Project harness

Maintains the repo's `CLAUDE.local.md`, the user's personal layer loaded after the team's `CLAUDE.md`.

Arguments: `$ARGUMENTS`. With `lesson`, follow `/project-harness lesson`; otherwise `/project-harness`.

The script does every file write; the only other write is the `git config` in Overrides. You draft prose and get approval:

```sh
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" extract   # repo facts as JSON
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" check     # sources changed since the last Facts write
uv run --script "${CLAUDE_SKILL_DIR}/project_harness.py" apply --section facts|overrides|lessons --from - [--append] <<'PH_DRAFT'
<approved section body>
PH_DRAFT
```

Pass drafts on stdin as above, never through a draft file: a file outlives the run.

It works on the cwd's work tree. In a `claude --worktree` worktree the file is a disposable copy, so pass `--root <main worktree>` to keep what you write.

`CLAUDE.local.md` holds four sections: Facts, Overrides and Lessons, each fenced by `<!-- project-harness:<section>:begin/end -->`, then Notes. A draft is the section's body only, without heading or markers. Notes belongs to the user: everything after the Lessons fence stays byte-for-byte as it is. The first `apply` on a file without markers moves its whole content into Notes unchanged. Above Facts sits an imports fence, `<!-- project-harness:imports:begin/end -->`, that only the script writes: `CLAUDE.local.md` turns off Claude Code's default `AGENTS.md` loading, so every `apply` puts `@AGENTS.md` there while the repo has `AGENTS.md` and neither `CLAUDE.md` nor `.claude/CLAUDE.md`, and empties it otherwise. Never draft it. `apply` also adds `CLAUDE.local.md` and `.worktreeinclude` to `.git/info/exclude` and `CLAUDE.local.md` to `.worktreeinclude`; mention the lines it reports under `added_lines`.

Approval is per section: show each draft as a diff against the current section, apply only what the user approves, and leave the file as it is for a declined draft.

## `/project-harness`

1. Run `check`, then `extract`. Read the team instruction files `extract` lists under `agent_docs` and every file it names that a draft below draws on.
2. **Facts**, when `check` reports `missing` or any changed, added or removed source; otherwise go to step 3. Draft the whole section:
   - Stack, in one line.
   - **Verification recipe**: which extracted commands to run, in order, before calling work done.
   - **Architecture boundaries**: which top-level directories or packages may depend on which, read from the code.
   - Config and convention files by path (`analysis_options.yaml`, `.swiftlint.yml`, commitlint, CONTRIBUTING).

   Reference, not copy: a short command goes inline; anything longer is named by its source path in prose. Write paths as plain text, never as `@` imports; the script writes the only one. Facts skip only what an `agent_docs` file with `loaded: true` already states; when the recipe needs a command such a file names, point to it ("the test command in team `CLAUDE.md`") instead of writing it again. An `AGENTS.md` with `loaded: false` is not in context, so it is a source like any other.
3. **Overrides**. Compare the team's `CLAUDE.md` / `AGENTS.md` / CONTRIBUTING with the user's global rules, already in context from session start (else `${CLAUDE_PLUGIN_ROOT}/global-rules.md`). For each conflict, ask which side holds in this repo and word the entry as an explicit contrast: ``Team `CLAUDE.md` (§Commits) says X; in this repo I do Y.`` On an update, re-confirm only the entries whose source file `check` reported, and carry the rest over verbatim.

   **Commit format.** The commit gate refuses anything but Conventional Commits unless the repo sets `osyuu.commitPattern`, a regex the subject must match instead. When the user picks the team's commit format, propose a pattern for it (e.g. `^[A-Z][A-Z0-9]+-[0-9]+ ` for `TODO-12 add filter`) with one subject it accepts and one it refuses. Only after approval run `git config --local osyuu.commitPattern '<regex>'`, and name the key in the entry: ``…; in this repo I follow it (`osyuu.commitPattern` = `<regex>`).`` An entry already keeping the team's format while `git config --local --get osyuu.commitPattern` prints nothing gets the same proposal on any run. When the user drops that override, run `git config --local --unset osyuu.commitPattern`.
4. **Lessons review**. Flag each lesson whose named files or commands no longer exist (path missing, command absent from `extract` and the repo). The user keeps or deletes each flagged one; a deletion is `apply --section lessons` with the full remaining list. Every other lesson stays exactly as written.
5. Apply the approved sections and report what was written.

## `/project-harness lesson`

1. Draft one line from this session:
   `- YYYY-MM-DD: <what happened>; next time: <what to do>; evidence: <commit hash | error message | command output>`
   The evidence is something this session actually produced, cited exactly.
2. With no such evidence, tell the user no lesson was recorded and what evidence would make one. Stop.
3. A lesson must hold for this repo on any machine. Decline one about this machine (installed tool versions, local paths, shell setup) or about how the user works in every repo, record nothing, and say where it belongs: a machine fact in `~/.claude/CLAUDE.md`, a rule for every repo in the global rules, edited in the user's osyuu skills repo. Stop.
4. Show the line. On approval, run `apply --section lessons --from - --append` with the line on stdin.
