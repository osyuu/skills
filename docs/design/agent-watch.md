# agent-watch

Status: requirements decided in grilling, 2026-12-22; design below, same day. Implemented in `agent-watch/`. This file is the only statement of the rules; change them here.

## Problem

Agents, several at once when subagents run, change files faster than the user can read. What the user sees at the end is the agent's own summary, which may omit, misstate or claim work that did not happen.

## Goal

A Claude Code mod that shows, live and grouped by agent, which files each agent changes, and opens any file to show the diff and what the agent did around it.

Two aims, in priority order:

1. **Not being misled**: the user can check an agent's claims against what happened.
2. **Understanding the project** by following the changes.

Where they conflict, the first wins: recorded facts take the main position; anything the agent says is secondary and labelled as its own statement (「自述」).

## Non-goals (first version)

- Pausing an agent, reverting a change, or approving one. View only.
- Deciding whether a statement is true or the work is good. Nothing is fed back to the model and nothing is blocked, so this is not a judge in the sense of `.out-of-scope/judge-hooks.md`.
- Using a model to summarise commands or infer reasons. It would be one more account to verify.
- Browsing history across sessions.
- Depending on Rex. It must work in any terminal.
- Choosing the left or right side: the surface places the pane.

## Packaging

- Plugin `agent-watch`, a second plugin of this repo in the `osyuu` marketplace, separate from `harness` so it can be disabled alone.
- A mod: hooks module in TypeScript/TSX.
- Command `/agent-watch` opens the pane. It never opens by itself, and stays open for the session once opened. It runs at once while an agent works (`immediate`); queued, it could not show anything live.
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

Never guess. The unknown-source group (「來源不明」) lists the agents running at the time.

Commands that are plainly read-only (`ls`, `grep`, ...) skip the check. When unsure, check. A writing command wrongly skipped must surface later as unknown source, never under another agent.

### Non-git projects

Only file-editing tools are tracked. The pane permanently shows that this is not a git project and that files changed by Bash are not listed.

### Storage

- A local folder outside the project; records are deleted after 7 days.
- Secret files (`.env`, keys and similar), binary files and files over 1 MB: record that they changed, never their content.
- Diffs come from the recorded content, not from `HEAD`, so a commit does not empty them.

### Failure

The tool's own failure never blocks or fails an agent's work. The pane shows the affected period as incomplete, e.g. 「14:32 到 14:35 的紀錄不完整」. A gap that looks like normal operation is the worst outcome.

## Pane: file list

```
● 主 agent
   main.dart        +4 −1
● subagent：修登入
   auth.dart        +12 −3  ⚠ 另一個 agent 也改過
▸ subagent：補測試（已結束，3 個檔案）
```

- Running agents first; ended agents below, collapsed.
- Within a group, most recently changed file first.
- A file changed by two agents appears in both groups, marked.
- Scratch files, files outside the project and git-ignored files fold into one line, 「其他 N 個檔案」, which opens. Folded, never hidden.

## File view

Pressing a file opens a full-window view; Esc returns to the conversation.

1. **Diff** (top): this agent's cumulative change to the file by default, then each single change, openable one by one.
2. **Why** (below), from three sources only:
   - the task given to the agent
   - what it did before changing the file, as the activity record below
   - what it said, labelled 「自述」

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

Test runs hidden in an unrecognised command cannot be seen, so when unclassified commands exist, the third is worded as "no test run recognised".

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
agent-watch/
  .claude-plugin/plugin.json   no `version`, for the reason in CLAUDE.md
  hooks/hooks.json
  hooks/register.tsx           wiring only: event -> recorder, component -> view
  hooks/model.ts               types, and the pure fold from entries to what is shown
  hooks/classify.ts            pure: a Bash command -> labels, read-only or not, test outcome
  hooks/snapshot.ts            one private git store per work tree
  hooks/recorder.ts            attribution; the only writer of the log
  hooks/host.ts                what the recorder needs from `$`, as a port tests can fill
  hooks/log.ts                 append, load, expire
  hooks/view.tsx               the three screens
  types/index.d.ts
  tests/*.test.ts(x)
  tests/real-git.mjs           the attribution stories again, on real git
```

The log is the one source of truth: an append-only list of entries (`agent`, `prompt`, `action`, `change`, `answer`, `gap`). Everything shown is a pure fold over it. `$.state` holds only what the interface needs (a revision number to redraw on, the selected screen, which groups are open).

### Snapshots

One bare git store per work tree, in the plugin's data folder, with its own index and objects and the project's objects as alternates. The project's index, refs and objects are never written. A snapshot stages changed and untracked, non-ignored files into the private index and writes a tree; a change set is the difference of two trees, so commits and restores need no special case.

Secret, binary and over-1-MB files enter the tree by hash only (`hash-object` without `-w`, `update-index --index-info`, `write-tree --missing-ok`), so a change is seen and the content is never stored.

Content before and after an edit made by a file-editing tool outside any work tree goes to one more store of the same kind.

### Attribution by interval

A work tree has a baseline tree and the set of loops that may have written since. A checkpoint takes a snapshot, attributes the difference, and becomes the new baseline. Checkpoints happen when a writing command starts and when it ends, serialised per work tree, so the set is constant between two of them.

- exactly one possible writer: that agent
- none, or more than one: unknown source, listing who was running

Possible writers are: loops with a writing command running; a command skipped as read-only that the engine did not confirm as read-only (`isReadOnly` on its result), with a checkpoint at once; a background command, from its return until it is known to have ended. A background command makes every Bash change in that period unknown source, because its writes cannot be told from anyone else's.

Three more kinds of possible writer have no certain author, so they count like a background command:

- an MCP tool, while it runs: nothing reports what it writes;
- `Monitor`, until its task ends;
- a process a command leaves behind (`&`, `nohup`) without waiting for it or killing it. Nobody reports its end, so the pane states the doubt for the rest of the session.

A command in one work tree counts as a writer of another only if it names that tree or climbs out with `..`.

When a command skipped as read-only turns out unconfirmed, changes already given to another agent during it become unknown source as well. A file an edit just changed and that changes again before the next checkpoint, as a formatter hook does, is unknown source unless its own agent is the only possible writer.

File-editing tools are exact: their result carries the content before, and the path is known. The path is left out of checkpoints while the edit runs, then the baseline moves for that path alone. A difference between the baseline and the edit's own "before" belongs to the interval, not to the edit.

Hooks sit on `tool.run`, after the permission prompt, so time the user spends deciding is not inside a command's interval.

### Cumulative diff

A file's changes by one agent are joined only where each starts from the content the previous one ended with. If something else changed the file in between, the parts are shown separately with a note, so another's change never appears in this agent's diff.

### Failure

Every hook runs the tool exactly once whatever happens in the recorder. An error or timeout opens a gap; the next good snapshot closes it and starts a new baseline without attributing what lies between. A resumed session, and a reload, open one the same way.

### Limits the pane states

While a command that may write is running, the pane says its changes are listed only once it ends.

Changes made through Bash to ignored files or outside the project are not seen. Neither are files inside a nested repository or a submodule. A permanent last line of the list says so.

The pane cannot tell these, and they are accepted:

- The user's own edit while exactly one agent's command runs goes to that agent.
- A script that writes into another work tree without the command naming it, or a daemon a plain command starts, is not recognised as a writer.
- A command that writes and names a secret file is recorded without its text, since the text may hold the secret.

## Verified

- The API reports each agent's directory (`AgentInfo.cwd`), its worktree included.
- Installed from a git marketplace over HTTP, the mod loads from the plugin cache and records.
- `--resume` keeps the session id, interactively and under `-p`, so earlier records are found.
- After `/clear` recording goes on under the new session id.
