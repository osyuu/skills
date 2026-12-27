# Disk reclaim

Status: direction settled in grilling, 2026-12-27. Implemented.

## Problem

Agents create build output, test data and worktrees, and nobody owns their end. On 2026-12-26 one project had about 40 GB in a background job's `tmp` and about 43 GB in two session scratchpads, nearly all of it a new Xcode build directory per check (sizes as reported by the sessions that cleaned up). The rule "delete it before you finish" does not cover a session that crashed, was interrupted or stopped halfway, and mixed content made every cleanup a manual investigation.

## Goal

For any project and any language, the space taken by agents' temporary areas has a ceiling. It holds after a session dies, needs no routine attention from the user, and the process that enforces it stays small and predictable.

## Non-goals

- Caches shared with the user: uv, npm, Go, Xcode's default DerivedData, simulators.
- Leftovers of an app's own bugs. Those are fixed in the app's project.
- A single process that fills the disk within minutes, Claude Code's `tasks/*.output` included. A file being written cannot be deleted safely.
- Files that agents write outside the areas in decision 1, worktrees included.

## Facts this design rests on

From code.claude.com docs, read through a sub-agent on 2026-12-27:

- The session scratchpad lives as long as the transcript: `cleanupPeriodDays`, 30 days by default, no size limit. Shortening it deletes transcripts too.
- `~/.claude/jobs/<id>/tmp` goes only when the job is deleted.
- Claude Code sweeps the worktrees of sub-agents and background sessions by the same age. For a worktree made with plain `git worktree add`, no cleanup is documented.

Measured on this machine, Claude Code 2.1.358, 2026-12-27:

- Scratchpads are at `/private/tmp/claude-<uid>/s/<id>/scratchpad`.
- A detached child started by a `SessionStart`, `Stop` or `SubagentStop` hook finished after `claude -p` had exited. An `async: true` hook was cut off at that exit. `PostToolUse` was not tried.
- After a linked worktree's folder is deleted directly, git refuses to switch to its branch or to delete it. `git worktree remove <path>` for the missing folder clears that registration and no other, also without `--force`. It refuses a locked one. With `--force`, a worktree rebuilt at the same path was deleted together with its files (git 2.51.1).
- `lsof` for the user took 0.2 s; walking a 3.4 GB build directory took under 0.1 s.
- After the build directories were deleted, everything left in the three areas came to about 2.6 GB.

## Decisions

"User" marks a choice the user made. The rest were proposed by the agent, also where the user agreed to them.

### What may be deleted

1. **What goes into a temporary area was judged disposable before it was put there** (user), so nothing about its content is examined at deletion, git included. The areas are every session scratchpad (`<temp root>/claude-<uid>/*/*/scratchpad`, where the temp root is `CLAUDE_CODE_TMPDIR`, else `/tmp`) and every `<config dir>/jobs/*/tmp`. Nothing outside them is deleted. That the known areas serve for this, instead of a separate opt-in directory, is the user's preference too, from Bojie Li's post.
2. **Deletion needs no confirmation**, and each one is logged.
3. **Anything worth keeping belongs elsewhere from the start.** `harness/global-rules.md`, § What the user cannot keep track of, tells agents to put in a scratchpad or a job's `tmp` only what may disappear at any time. Deliverables, backups, logs that a document cites and uncommitted or unpushed work never go there. Nothing detects a breach (user: valuable data gets handled on purpose anyway).
4. **Where a worktree goes is decided when it is created** (user). A throwaway one, for a review or a test run, goes into the scratchpad and is reclaimed like everything else there. One for real work goes under `.claude/worktrees/`. The reclaimer never deletes it; whoever made it runs `git worktree remove` once it is merged. The same section of the global rules says so.

### When the ceiling is exceeded

5. **Ceiling: 30 GB** over all areas together. An estimate: the largest single session known held 28 GB.
6. **Unit: a direct child of an area, 100 MB or larger.** Smaller ones stay; they free little and are where notes and patches live. Size is allocated blocks, a hard-linked file counted once. APFS clones are counted in full, so reclaiming can start early.
7. **Order: least recently used first, until the total is under the ceiling.** Last use is the newest mtime or ctime of any file inside. An item is skipped only when deleting it could break running work or cannot be done safely:
   - It has an open file or a process's working directory inside it.
   - It was used within the last 2 hours (an estimate).
   - A volume is mounted inside it, part of it is unreadable, or it holds another user's files.

   When only skipped items are left, the total stays above the ceiling and the log says so.
8. **The registration of a deleted worktree is cleared.** When the item or a direct child of it is a linked worktree (its `.git` is a file pointing into some repository's `worktrees/<name>`), the reclaimer runs `git worktree remove <original path>` in that repository.
   - It runs after the rename in decision 14 and before the deletion, since a run killed during a long deletion leaves only the renamed folder, from which the next run cannot tell the original path.
   - Never `git worktree prune`: it would also drop worktrees on a disk that is not mounted. Never `--force`, for the reason under Facts.
   - It never decides whether something is deleted. When the main repository is gone or lay inside the same item, nothing is done. Any refusal or failure is logged and the run goes on.
   - The `.git` file was written by an agent and can point anywhere, so fsmonitor and hooks are off, inherited `GIT_*` variables are dropped and the call has a time limit.

### Who runs it

9. **No resident worker and no system schedule.** A hook on `SessionStart` and on `PostToolUse` for Bash starts the reclaimer as a detached process and returns at once. Temporary areas grow only while agents work, so agents' own actions are enough of a clock, and the next session cleans up after a dead one.
10. **At most one scan per 30 minutes per machine, one at a time.** A timestamp file is checked first; a kernel file lock, released when the process dies, covers simultaneous starts.
11. **Our own script, standard library only**: `harness/hooks/reclaim.py`, run with `uv run --script`. The two tools examined, agent-gc and lysosome, describe no total ceiling and do not mention Claude's temporary areas; both are young, and an update could change what gets deleted unattended.

### Failing safe

12. **Any doubt about running work means no deletion.** If `lsof` is missing, fails or returns nothing, the run deletes nothing. Symlinks are never followed, an area reached through a symlink is ignored, and entries of another uid are skipped.
13. **Check again right before each deletion**: open files and last use. If anything changed, skip the item.
14. **An item is renamed inside its area first, then deleted**, so a build never finds a half-deleted directory. A renamed leftover of an interrupted run is deleted first by the next run.
15. **Log**: `~/.cache/osyuu-harness/reclaim.log`, one line per deletion (time, path, size, last use), one per registration that could not be cleared, and one per run that failed, found no scratchpad root or stayed over the ceiling. Older lines are dropped past 1 MB. The hook prints nothing into the conversation.
16. **`--dry-run`** prints what a run would delete and why each other item is kept, ignores the 30-minute limit and changes nothing.

## Edge cases

| Case | Result |
|---|---|
| Two sessions trigger at once | One scan; the other exits |
| The machine sleeps or the reclaimer is killed halfway | The lock is released; the next run finishes the leftover |
| A session resumes after its build directory was deleted | It rebuilds |
| One running session exceeds the ceiling by itself | Its items unused for 2 hours go; newer ones stay, and the log records the excess |
| A job's `tmp` or a scratchpad disappears during the scan | Treated as already gone |
| Claude Code moves its scratchpads | Nothing is deleted, and the log says that no root was found |
| A large deliverable, or a repository with uncommitted or unpushed work, was left in a temporary area | It can be deleted. Accepted; decision 3 is the only protection |
| Something in a temporary area is only read, such as an unpacked tool that is not running at that moment | It counts as unused and can be deleted. Accepted: macOS does not update access times reliably |
| A deleted linked worktree was locked, or lay deeper than a direct child of the item | Git still lists it until someone runs `git worktree unlock` where it applies, and `git worktree prune`. Accepted |
| A worktree elsewhere belongs to a main repository in a temporary area | It stops working when that repository is deleted. Accepted, like the first of these |
| A worktree under `.claude/worktrees/` was merged long ago | It stays until someone removes it. Accepted (user) |
| `uv` is missing | The reclaimer does not run, like every other hook here |

## Rejected alternatives

- **A separate disposable directory that agents must opt into**: an agent that forgets it escapes the ceiling, and both known cases were already in temporary areas.
- **Recognising build output by name**: a list per language, and a wrong match deletes real files.
- **Deleting by age inside the temporary areas**: the 43 GB built up in days, and there was no data to choose an age from.
- **Deleting at the end of a session only**: a dead session never gets there.
- **launchd or a resident worker**: one more thing installed on every machine, with no work to do while no agent runs.
- **An `async: true` hook**: cut off when `claude -p` exits.
- **Keeping git repositories with local work in temporary areas**: it needed one more rule for each kind of repository, and it pinned ordinary garbage (a clone whose lockfile npm rewrote, a scaffolded project, a review worktree), so the ceiling did not hold.
- **Removing merged, idle worktrees automatically**: two worktrees of a real project took 322 MB each, against about 83 GB in temporary areas. It also reaches into project folders and deletes git-ignored files there, such as `.env`.
- **Moving a worktree into a temporary area once it is no longer needed**: someone has to remember it, and a plain move breaks git's registration.

## Changes

| File | Change |
|---|---|
| `harness/hooks/reclaim.py` | New: trigger and reclaimer |
| `harness/hooks/hooks.json` | `SessionStart` and `PostToolUse` (Bash) entries |
| `harness/global-rules.md` | Decisions 3 and 4; the file stays under the 10,000-character cap |
| `.out-of-scope/judge-hooks.md` | Admit this kind of hook: it blocks nothing, tells the model nothing and does not look at the quality of code |
| `GLOSSARY.md` | Terms: temporary area, reclaimer |
| `README.md`, `README.zh-TW.md`, `README.ja.md` | Hook row and design document row |

## Acceptance criteria

Checked on fixture directories with a lowered ceiling, never on the real areas. The checks are not kept as a suite (`.out-of-scope/harness-tests.md`).

- [x] Over the ceiling, the least recently used large items go first and deletion stops once the total is under it.
- [x] Under the ceiling, nothing in a temporary area is deleted.
- [x] An item with an open file or a working directory inside, one used within 2 hours and one under 100 MB all survive.
- [x] Over the ceiling and idle, a dirty clone, a clone with unpushed commits, a linked worktree, a scaffolded repository and an Xcode build directory all go. The same ones used recently or held open stay.
- [x] After a linked worktree is deleted, its branch can be switched to in the main repository and its commits are there. The registration of another missing worktree stays.
- [x] A locked worktree, a missing main repository, a missing `git` and a run killed before the deletion do not stop the reclaiming.
- [x] A worktree outside the temporary areas is never touched, however old and however far over the ceiling.
- [x] With `lsof` failing, nothing is deleted.
- [x] A symlink inside an item does not lead to deletion outside it.
- [x] Two simultaneous triggers cause one scan; a run killed halfway is completed by the next.
- [x] The hook returns without waiting for the scan, and the scan finishes after `claude -p` exits, triggered from `PostToolUse` as well.
- [x] `--dry-run` on the real machine lists its candidates and changes nothing.
