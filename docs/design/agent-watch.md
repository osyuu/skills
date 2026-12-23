# agent-watch

Status: requirements decided in grilling, 2026-12-22; design below, same day. Implemented in `harness/hooks/agent-watch/`. This file is the only statement of the rules; change them here.

## Problem

Agents, several at once when subagents run, change files faster than the user can read. What the user sees at the end is the agent's own summary, which may omit, misstate or claim work that did not happen.

## Goal

A Claude Code mod that shows, live and grouped by agent, which files each agent changes, and opens any file to show the diff and what the agent did around it.

Two aims, in priority order:

1. **Understanding a change at a glance**: what it is for, then its diff, as a commit in an IDE gives them.
2. **Not being misled**: what is recorded stays true, and the way an agent got there can be opened.

Decided by the user on 2026-12-23, after using the first version: a person reads the point, not a page. The first screen carries one line of intent and the files; everything else is a press away. Anything a model or an agent wrote is marked (「AI」, 「自述」).

## Non-goals (first version)

- Pausing an agent, reverting a change, or approving one. View only.
- Deciding whether a statement is true or the work is good. Nothing is fed back to the model and nothing is blocked, so this is not a judge in the sense of `.out-of-scope/judge-hooks.md`.
- Using a model for anything but the one-line intent of a task.
- Browsing history across sessions.
- Depending on Rex. It must work in any terminal.
- Choosing the left or right side: the surface places the pane.

## Packaging

- Part of the `osyuu-harness` plugin, decided by the user on 2026-12-23 for version 1; before that a plugin of its own. It can no longer be disabled alone.
- A mod: hooks module in TypeScript/TSX.
- `/osyuu-harness:agent-watch` and `/agent-watch` open the pane. It never opens by itself, and stays open for the session once opened. The full name comes from `commands/agent-watch.md`, since a module cannot register a name with a colon; such a command waits for the end of the turn. The short name runs at once while an agent works (`immediate`), which is when the pane is wanted.
- Interface text is Traditional Chinese.

## Recording

- Recording starts at session start, whether or not the pane is open, so a pane opened late shows earlier changes.
- Covers the main agent and every subagent. An agent in its own worktree is included and labelled as such.
- Records persist after an agent ends, for review in the same session, including after resuming it.

### Attribution

| Change | Goes to |
|---|---|
| Edit / Write and other file-editing tools | The calling agent |
| Bash, found by comparing files before and after the command | The calling agent |
| Commands of two agents overlap and the change cannot be told apart | Unknown source |
| Written by a background command after its call returned | Unknown source |
| Found at a later check with no command to match, including the user's own editor changes | Unknown source |

Never guess. The unknown-source group (「不確定是誰改的」) lists the agents running at the time.

Commands that are plainly read-only (`ls`, `grep`, ...) skip the check. When unsure, check. A writing command wrongly skipped must surface later as unknown source, never under another agent.

### Non-git projects

Only file-editing tools are tracked. The pane permanently shows that this is not a git project and that files changed by Bash are not listed.

### Storage

- A local folder outside the project; records are deleted after 7 days.
- Secret files (`.env`, keys, credential files; by name, also when edited through a link of that name, and tracked files the project stores through a git filter, which may encrypt them, unless its name says it only tidies text; `aws_credentials`, `client_secret.json`, `secret.yaml`, `.secrets`, `.dev.vars` and `*.tfvars` count by name, since a wrong hit only hides a diff), binary files and files over 1 MB: record that they changed, never their content.
- Diffs come from the recorded content, not from `HEAD`, so a commit does not empty them.

### Failure

The tool's own failure never blocks or fails an agent's work. The pane shows the affected period as incomplete, e.g. 「14:32 到 14:35 可能有漏」. A gap that looks like normal operation is the worst outcome.

## Pane: task list

```
▾ 修正登入逾時後畫面卡住 AI
     auth.dart        +12 −3
     login_page.dart  +4 −1
▸ 補上註冊頁的欄位檢查 AI
     ✗ 測試失敗
```

- A task is what one agent did for one prompt. It is listed if it changed files, is running, or its last test run failed.
- Running tasks first, then the latest. The running ones and the first stand open.
- 「✗ 測試失敗」 goes away once a later run by any agent passed: agents often make a test fail once on purpose. A pass of another suite clears it too; that is accepted.
- A file changed by two tasks of different agents appears in both, marked.
- Files outside the project and git-ignored files fold into one line, 「其他 N 個檔案」, which opens. Folded, never hidden.
- What is wrong with the record now (an open gap, nothing recorded, a background command) is stated above the list. A gap that is over is one dim line below it, since every resumed session has one; the process view lists them all.
- A file that was on screen is ticked and dimmed until it changes again.
- Pressing 「✗ 測試失敗」 opens a tab with the names of the failed tests, taken from the runner's output, at most 20, and the command. Names are not kept where the command is withheld.
- Warnings are in everyday words: 「不確定是誰改的」, 「可能有漏」.

### Intent

- One line, written by the small model from the task, the agent's last answer and the diffs, cut to about 15,000 characters. Marked 「AI」. Until it is there, or if it fails, the line shows the task's name.
- It is asked for only while the pane is open, once a task has ended, and again if the task changes more files. Opening the pane late asks for the latest 10.
- The content of a file that is not kept (secret, binary, over 1 MB) never goes to the model.
- It covers the diff of that task only, not work the report tells of others. A reply without Chinese is dropped, and the task's name stays.
- What it costs is not shown: measured on 2026-12-23 at about US$0.0002 a task, and the user has no use for it on screen.

## File view

Everything happens in the one pane, never full-window, and nothing on screen moves but the pane's own content (decided by the user on 2026-12-23: going to full screen and back is tiring).

- The pane draws a strip of tabs of its own: 「改動」 (the list), then one per opened file, each with ✕. Pressing a file that has a tab shows that tab. At most 8; the oldest goes.
- A file tab holds 「‹ 上一個」 and 「下一個 ›」 through all files of the list, the intent, and the diff of that task's changes to the file. Leafing reuses the one tab.
- 「看過程」 turns the same tab to the agent's record: its task, the facts, its summary labelled 「自述」, and the activity record below.
- Once a tab is open the pane keeps one height, where it sits above the prompt.

Why not a Claude Code pane per file: opening an open pane only changes its title, it stays behind (2.1.356), and closing it first makes the screen jump.

Thinking text is not a source: it is almost always empty (see Facts).

## Activity record

Raw commands are unreadable in bulk, so fixed rules in code turn them into plain lines:

```
看了 6 個檔案：auth.dart、login_page.dart…
改了 auth.dart（+12 −3）
跑了測試：失敗，2 個沒過
執行了 1 個無法歸類的指令
```

- Consecutive reads merge into one line.
- The original command shows only when a line is opened.
- A command no rule recognises is listed as 「無法歸類」, never dropped or guessed.
- Bash's `description` is written by the agent; where shown, it is labelled 「自述」.

## Facts beside the summary

An agent's final summary is shown next to facts the program can establish, for the user to compare:

- the last test run failed
- files changed after the last test run, with no rerun
- the agent ran no tests

Test runs hidden in an unrecognised command cannot be seen, so when unclassified commands exist, the third is worded as "no test run recognised". So it is after a build tool (`make`, `mvn`, `gradle`, a package script), an MCP tool, or a git command that runs hooks or commands (`commit`, `push`, `merge`, `rebase`, `bisect run`; not with `--no-verify`), any of which may run tests unseen. Other git commands do not weaken the wording.

"Passed" needs proof that tests ran and that the run ended well:

- The exit code is the run's own and clean, and a known summary shows a passed test: "passed".
- The exit code is hidden (`| tail`, `; echo`) and the whole output, or a summary that speaks for the whole run, shows passed tests: the pane says that the summary shows a pass and the exit code was not seen, never plainly "passed", since a missed coverage threshold or an aborted run may show only there.
- The runner is one whose summary is not known here, with a clean exit of its own: the pane says that it ended cleanly and that no result can be read, never "passed".
- Anything else is unknown: a filter other than `tail`, on the test or on a group around it, or a log read back later.

Behind a package script or `make` the name of the script proves nothing, and neither does a clean exit alone: the first two points need a known summary with a passed test, and the second the whole output too, since the script may run several steps. A failure any step prints counts, also in the words of the package manager or `make`. When the last run is unknown and the last run with a known result failed, the pane says that too.

A number of failed tests is given only where it is the whole number; a suite that could not load or a crash makes it incomplete.

What the pane says of the last test run holds for the last run it recognised. If a command no rule recognises, or one that may run tests, came after it, the pane says that one may have been a test run, and never "not run again".

What the command of a test run changed is not said to come after the test: with later steps that may write, the pane says the order is unknown; staging and committing are no such steps.

While a gap is open or lies within an agent's time, "no file changed" is worded as "no change recorded, the record is incomplete".

One command's changes are compared once, at its end. When it had other steps both before and after the test, the pane says that some of its changes may be later than the test.

## Acceptance

Done when each of these has been run for real:

1. Two subagents change different files at once; each file is under the right agent.
2. An agent changes a file through Bash; it is listed.
3. Two agents' Bash commands overlap; the ambiguous change is under unknown source.
4. An agent commits after changing a file; its diff is still shown.
5. Tests fail and the agent says it is done; the failed run is marked beside the summary.
6. A Bash command no rule recognises shows as 「無法歸類」.
7. The tool fails; the agent is unaffected and the pane shows the record as incomplete.

## Facts the decisions rest on

From this machine, 2026-12-22:

- 40 most recent subagent transcripts: 406 of 412 thinking blocks empty. 933 distinct Bash calls, 381 with a `description`. By a rough regex: 547 read or search, 193 possible file writes (scratch included), 161 git reads, 16 test/build/lint, 16 other. No file-editing tool was among the 15 most frequent block types.
- One `git status` in 13 projects: 43 to 449 ms, one at 1178 ms. A before-and-after check costs about twice that per command. 7 other project folders are not git repositories.

From the mod API types of Claude Code 2.1.355:

- Tool call events carry `agentId`, absent for the main agent.
- The terminal docks a pane only in fullscreen from 110 columns, at most 45% wide; otherwise it sits above the prompt.
- `placement: "full"` gives a pane the whole window in fullscreen; elsewhere it is the tallest inline seat.
- The `Code` element draws unified diffs (`format: 'diff'`).

From a probe on the 13 git projects, 2026-12-22: a snapshot through a private index and object directory (see Design) took 73 to 371 ms, about 100 ms typically, and left each project's `git status` unchanged.

## Design

### Shape

```
harness/
  commands/agent-watch.md      the command's full name
  hooks/hooks.json             names the module beside the gates
  hooks/agent-watch/
    register.tsx               wiring only: event -> recorder, component -> view
    model.ts                   types, and the pure fold from entries to what is shown
    classify.ts                pure: a Bash command -> labels, read-only or not, test outcome
    snapshot.ts                one private git store per work tree
    recorder.ts                attribution; the only writer of the log
    host.ts                    what the recorder needs from `$`, as a port tests can fill
    log.ts                     append, load, expire
    intent.ts                  pure: the request for a task's intent, and what is taken of the reply
    tabs.ts                    pure: the tabs inside the pane
    view.tsx                   the three screens
  types/index.d.ts
  tests/agent-watch/*.test.ts(x)
  tests/agent-watch/real-git.mjs  the attribution stories again, on real git
```

The log is the one source of truth: an append-only list of entries (`agent`, `prompt`, `action`, `change`, `answer`, `gap`). Everything shown is a pure fold over it. `$.state` holds only what the interface needs (a revision number to redraw on, the selected screen, which groups are open).

### Snapshots

One bare git store per work tree, in the plugin's data folder, with its own index and objects and the project's objects as alternates. The project's index, refs and objects are never written. A snapshot stages changed and untracked, non-ignored files into the private index and writes a tree; a change set is the difference of two trees, so commits and restores need no special case.

Secret, binary and over-1-MB files enter the tree by hash only (`hash-object` without `-w`, `update-index --index-info`, `write-tree --missing-ok`), so a change is seen and the content is never stored.

The private index starts as a copy of the project's, without its `skip-worktree` and `assume-unchanged` marks, which would hide changes. Files the project stores through a clean filter are read again from the work tree, since the stored form is not what the file holds.

A file that git lists only because an ignore rule went is not a change: since the last snapshot it was not touched, and no folder above it moved there. A folder is the same one only while its inode is.

Content before and after an edit made by a file-editing tool outside any work tree goes to one more store of the same kind.

### Attribution by interval

A work tree has a baseline tree and the set of loops that may have written since. A checkpoint takes a snapshot, attributes the difference, and becomes the new baseline. Checkpoints happen when a writing command starts and when it ends, serialised per work tree, so the set is constant between two of them.

- exactly one possible writer: that agent
- none, or more than one: unknown source, listing who was running

Possible writers are: loops with a writing command running; a command skipped as read-only that the engine did not confirm as read-only (`isReadOnly` on its result), with a checkpoint at once; a background command, from its return until it is known to have ended. A background command makes every Bash change in that period unknown source, because its writes cannot be told from anyone else's.

Three more kinds of possible writer have no certain author, so they count like a background command:

- an MCP tool, while it runs: nothing reports what it writes. A refused call is over once its batch of tool calls is, and any is over when its agent ends;
- `Monitor`, until its task ends;
- a process a command leaves behind. The system is asked, not the command's text: when a command ends, a process group whose leader is gone and whose processes all started since the command began was left behind. It counts until the system lists no process of that group, which is asked again whenever a command starts or ends. For a command run in the background the question is asked when its task ends, by whichever event tells that, with the command's own start; until then the task itself counts. Left out are a process at a terminal and one whose environment names another engine (`CLAUDE_PID`, the only variable read), since another session left it. So is a build or helper server that writes only when a client asks it to, by a short list (the C# compiler server, MSBuild nodes, Gradle and Kotlin daemons, `adb`, sccache, watchman, git's credential cache and file system monitor). If the system cannot be asked, a command holding `&` counts for the rest of the session.

A command in one work tree counts as a writer of another only if it names that tree or climbs out with `..`. Which trees a command may write in is told from the certain part of each path it names, never by guessing what the rest becomes. The certain part is what stands before the first glob, brace, substitution or variable the command does not set, taken from the folder the command is in there. A path that is certain to its end names the tree it lies in, and only the innermost; one that is a folder above a tree, by itself or as the certain part, may be any tree below it, except that the root of a known tree named plainly is that tree alone. The same holds for the folder a `cd` enters. A `cd` or path with no certain part may be any tree. In doubt a command counts as a writer, so a change is of unknown source rather than another agent's.

`git worktree list` gives the project's work trees, so all of this needs no look at the disk; those a command may write in are met before it runs, up to a bound, and a gap names what was not met. Other repositories are looked at only for files kept encrypted there. Where a command names more of them than can be looked at, its text is withheld as not checked, not as naming a secret. A work tree first met later takes over every possible writer already under way.

Background commands are kept in the log, so a reload does not forget them, and are handed on at `/clear`. After a resume the engine is another process: its predecessor's tasks are taken as ended, a process left behind is asked about again. A Stop lists the tasks the engine still has: those missing have ended, and an unknown shell, monitor or MCP task joins. Subagents and workflows on that list are not writers of their own, since their tool calls are seen.

A command or an MCP call still under way at `/clear` or a reload stays a possible writer, of no certain author, until it ends or no agent is running.

When a command skipped as read-only turns out unconfirmed, changes already given to another agent during it become unknown source as well. A file an edit just changed and that changes again before the next checkpoint, as a formatter hook does, is unknown source unless its own agent is the only possible writer.

File-editing tools are exact: their result carries the content before, and the path is known. The path is left out of checkpoints while the edit runs, then the baseline moves for that path alone. A difference between the baseline and the edit's own "before" belongs to the interval, not to the edit. When somebody else could write the file during the edit, the content on disk is not taken for the edit's.

Hooks sit on `tool.run`, after the permission prompt, so time the user spends deciding is not inside a command's interval.

### Cumulative diff

A file's changes by one agent are joined only where each starts from the content the previous one ended with. If something else changed the file in between, the parts are shown separately with a note, so another's change never appears in this agent's diff.

### Failure

Every hook runs the tool exactly once whatever happens in the recorder. An error or timeout opens a gap; the next good snapshot closes it and starts a new baseline without attributing what lies between. A resumed session, and a reload, open one the same way. While git cannot be read at all, the gap stays open until it can. A work tree removed by a command that did more than delete, or by no command while something in the background may have written there, leaves a gap, since its last changes were never compared.

### Limits the pane states

While a command that may write is running, the pane says its changes are listed only once it ends.

Changes made through Bash to ignored files or outside the project are not seen. Neither are files inside a nested repository or a submodule. A permanent last line of the list says so.

The pane cannot tell these, and they are accepted:

- The user's own edit while exactly one agent's command runs goes to that agent.
- A process that leads a group or session of its own, as a daemon or a job under `set -m` does, is not seen as left behind; nor is one left by a `claude` that a command started. An app opened by the user while a command runs may be taken for left behind, and so may what another session left if it is only programs of macOS itself (`sh`, `sleep`), whose environment the system hides. Both cost certainty until they end; neither names a wrong agent.
- A build or helper server missing from the list counts as left behind while it lives.
- A secret file changed by a command that names it in no way, or only by a path with nothing certain in it (`"$f"`, `for f in $(git ls-files)`, `git grep … | xargs sed`, `find . -exec`) leaves that command's text in the log. An encrypted repository below a named folder, and an ignored secret file matched only by a glob, are not looked for.
- A clean run of a runner whose summary is not known here (rspec, phpunit, ctest, deno, nextest, mvn, gradle, mix, patrol) is never called passed.
- A command that names no folder above a tree and yet writes in it, as `find . -exec` in the main tree does in the trees below it, is not seen as its writer.
- A linked work tree that a command itself creates and then changes has nothing to compare with: a gap names it.
- `go test` whose tests were all skipped prints the same `ok` as a pass, and is shown as one.
- A script that writes into another work tree without the command naming it, is not recognised as a writer.
- Files under Git LFS are compared with their pointer at first, so the first change to one may show wrong line counts or an extra change of unknown source.
- A file under any other filter shows no diff.
- A new file that a git filter would encrypt is kept with its content until the project tracks it and a new session starts.
- A command that writes and names a secret file is recorded without its text, since the text may hold the secret.

## Verified

- The API reports each agent's directory (`AgentInfo.cwd`), its worktree included.
- Installed from a git marketplace over HTTP, the mod loads from the plugin cache and records.
- `--resume` keeps the session id, interactively and under `-p`, so earlier records are found.
- After `/clear` recording goes on under the new session id.
- The engine's process id, as a command it runs sees it, stays the same within a session and differs after `--resume`.
