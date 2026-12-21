# Project harness: findings to fix (round 2)

From `/pstack:interrogate` on `8b4a6cf..a72766f`, focus on the commit gate (Decision 15). Two reviewers; the coordinator reran the commands below against both the `8b4a6cf` gate and the new one. Nothing found in `project_harness.py` or SKILL.md.

Delete each entry when its fix lands; delete the file when empty.

1. **A non-UTF-8 `osyuu.commitPattern` value crashes the gate.** `commit_pattern` decodes git's output with `text=True` and catches only `OSError`. With `printf '[osyuu]\n\tcommitPattern = ^\xa5\\\\\xaf\xe0\n' >> .git/config`, the command `git commit -m "feat: x" && git push --force origin main` makes the new gate exit 1 with `UnicodeDecodeError`; the old gate returned the force-push `ask`. A crashing hook is non-blocking, so the commit goes unchecked and the force-push `ask` is lost. Required: no crash; refuse like an invalid regex, and keep every other verdict.

2. **Wrong target repo leads to wrong denies.** `commit_dir` knows only the hook cwd, literal `cd` and `git -C`. Reproduced:
   - New wrong denies the old gate did not make (cwd has the pattern, commit lands in a repo without it): `cd "$OTHER" && git commit -m "feat: add x"`; `(cd ../pat && git pull); git commit -m "feat: add x"` from a repo without the pattern (the subshell `cd` is applied outside it, since `segments()` splits on parentheses). Reviewers also report `pushd ../B && …` and `cd ../plain 2>/dev/null && …`.
   - Pattern not applied where the commit lands (same deny as the old gate, but the subject matches the landing repo's pattern): `GIT_DIR=<pat>/.git git commit -m "TODO-12 add filter"`; reviewers also report `--git-dir=`, `cd -`, `cd -P`.
   This breaks the docstring's bias (rather miss a block than block wrongly) and Decision 15's "the repo the commit lands in". Required (decided 2026-12-21, option a, now in Decision 15): when the target is uncertain, accept a subject matching Conventional Commits or any candidate repo's pattern.

Not a finding (not measured): a catastrophic-backtracking pattern such as `^(a+)+$` could hang the gate; `timeout` is not installed here, so no reviewer measured it.
