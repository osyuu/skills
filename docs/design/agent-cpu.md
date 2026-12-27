# Agent CPU use

Status: implemented, 2026-12-27. Direction settled in grilling the same day.

## TODO

- [x] Implement the decisions below.

## Problem

When a session fans out sub-agents that build and test, nothing limits how much of the machine they use together. Each agent behaves reasonably alone. The user noticed by the machine becoming busy, not from the agents. Overload also makes results unreliable: tests hit their timeouts, and a hang cannot be told from slowness.

## What happened

One `/pstack:interrogate` run on an iOS project, on a Mac with 14 cores. Three reviewers each had their own worktree, simulator and DerivedData, as arena asks. At the same time the main session ran a test build and a Release build.

| Time | State | 1-minute load |
|---|---|---|
| 16:53 | 4 simulators booted, 4 `xcodebuild test` plus 1 Release build running or just finished | 262 |
| 17:31 | one shared slot (see first attempt) | 3.3 |
| 17:34 | two slots, reviewers wrapping up | 35 |

At 16:53 the highest single process was at 135% CPU, and most of the top entries were simulator runtime processes. How the load splits between booted simulators, the app under test and compilers was not measured.

## What was tried

1. **One slot for the whole machine**: every `xcodebuild` ran through `lockf -k <file> nice -n 10 <command>`. The load dropped, but the queue stalled. A test that hung until its timeout held the slot for at least 10 minutes with the CPU idle, while a Release build and two agents waited over 18 minutes.
2. **Two slots plus a 60-second limit per test.** Introduced at 17:33 as the reviewers were wrapping up, so how well it works is not known.

```bash
#!/bin/bash
# Runs a command in one of two machine-wide slots.
D=<shared directory>
while :; do for n in a b; do
  /usr/bin/lockf -k -s -t 0 $D/slot-$n.lock nice -n 10 "$@"; r=$?
  [ $r -ne 75 ] && exit $r   # 75: slot taken. A command that itself exits 75 would be run again.
done; sleep 2; done
```

## Lessons

- Arena's "each candidate gets its own worktree" isolates files, not CPU. For a mobile project it multiplies simulators and full builds.
- A slot counts commands, not load. A hung or waiting command occupies it like a busy one, so slots need a time limit per command.
- The limit has to be in the first brief. Agents already in a long tool call receive a later message only after that call.
- The main session's own builds count too.
- `lockf` releases the slot when its process dies, so a crashed agent leaves no stale lock.

## Goal

With several agents building and testing at once, the Mac stays usable and test results stay trustworthy: no timeouts caused by overload. A hung command does not make everyone else wait for long. When resources are short, this comes before the total speed of the agents.

## Non-goals

- Builds that the user starts in their own terminal or in Xcode.
- Reviewers sharing one build. Each adds its own failing test, so the code differs, and it would mean changing pstack.
- Shutting down simulators that an agent left booted (decision 11).
- Calls that do not go through `PATH`: `xcrun xcodebuild`, absolute paths, `./gradlew`.

## Facts this design rests on

Measured on this machine, 14 cores, Xcode 27.3, 2026-12-27:

- A folder that a `SessionStart` hook puts first on `PATH` through `CLAUDE_ENV_FILE` catches `xcodebuild` in the main session, inside a script, and in a sub-agent. `xcrun xcodebuild` goes past it. An absolute path was not tried.
- Load average misleads. With every simulator shut down and about one core in use, the 1-minute load still read 69, and fell to 16 after 90 seconds.
- During one `xcodebuild test`, watched for about 40 seconds, simulator system processes took about 4 cores while a simulator booted, compilers at most about 0.3 cores, and all sampled processes about 6 cores at most. Load read 112 to 139. A full compile and an idle booted simulator were not measured.
- In past transcripts, 25 foreground `xcodebuild` tests took 37 s (median) and 281 s (longest). 2 of 78 `xcodebuild` calls used `xcrun`.

Measured with Claude Code 2.1.358, in the main session and in a sub-agent: a foreground Bash call that times out is not killed. It moves to the background, keeps running, and the agent hears when it ends. Stopping a task sends SIGTERM to its process group and SIGKILL about 1.5 seconds later. Bash calls run in their own process group.

Existing tools were looked at (CPUPlumber, agent-throttle, loadmaster, load-lock, waitlet, xq, pueue, GNU `sem`), from their pages only; none was run. Those made for agents were at most about three months old, where a date was found, and nearly unused. The READMEs read ask the agent to prefix or request, so the `PATH` wrapper would be needed anyway.

## Decisions

"User" marks a choice the user made. The rest were proposed by the agent, also where the user agreed to them.

### The limit

1. **Scope: all Claude sessions on the machine share one limit**, the main session's own builds included. The slots therefore live outside the scratchpad, which is per session.
2. **What is limited: the number of heavy commands running at once**, not load average.
3. **Two slots, shared by all languages.** Two simulators booting take about 8 cores, three about 12.
4. **Enforcement: a `PATH` wrapper**, a script with the command's name in a folder that a `SessionStart` hook puts first on `PATH`. Agents need not know about it. It delays commands and judges no code, so it is not a judge hook; add its class to `.out-of-scope/judge-hooks.md`.
5. **Own scripts on `flock(2)`**, the lock behind macOS's `lockf`, no third-party package. The harness updates itself on every machine, which is too much trust for a package this young.
6. **The first version covers `xcodebuild` only.** Queries that build nothing (`-version`, `-list`, `-showBuildSettings` and the like) never wait.

### While a command waits or runs

7. **A waiting command simply waits**, and says on stderr that it waits for a slot, that nothing has started yet, and later that it got one. It needs no rerun: a call that times out while waiting goes on in the background (see Facts). An exit after 30 seconds with a request to rerun was settled first, on the wrong premise that a timed-out call dies; it would also have failed scripts for no reason. A timeout that the caller sets around the call (`timeout 400 xcodebuild test`) counts the wait, and the wrapper cannot stop that clock. So the waiting line says so, and a call that is ended from outside says why there is no result: it never started, or it waited so long and ran so long.
8. **Time limit: 10 minutes from getting the slot**, waiting not counted. Then the command and every process it started are ended, with a distinct exit code and a message that this is the time limit and not a test failure. An agent can set a longer limit for one call; the message says how. This line and those of a call that was ended from outside start with `error: `, because agents read build logs through `grep -E "error:|failed|passed"`, and without the line the run looks clean. No other message of the wrapper contains `error:`.
9. **A heavy command started by one that holds a slot does not queue again** (`flutter build ios` calls `xcodebuild`). Otherwise two such commands wait for each other forever.
10. **When the wrapper itself fails, the real command runs without a limit** and a warning is printed.
11. **Simulators are never shut down.** Nothing tells one that an agent left behind from one the user is using. This includes simulators left by decision 8.

Also:

- The command's arguments, input, output and exit code pass through unchanged. The wrapper's own messages go to stderr.
- The slot is free again as soon as the command ends, also when the agent, the Bash call or the session was interrupted. An interrupted call must not leave its build running without a slot, and no message may delay the end of the build or block while the call holds a place in the queue or a slot.
- Two agents starting the same command are two commands. Slots go first come, first served: a later call never gets one before a call that asked earlier and is still alive. Otherwise a script that builds several times in a row takes its slot again at once, and the others wait for all of its builds.

### Other languages

12. **A skill adds a language** (user). The queue is generic; a language is one entry in a settings file, and `xcodebuild` is the built-in first entry and the example.
13. **The user starts the skill**, in the project that has the problem (`disable-model-invocation: true`). It:
    - finds which commands of that toolchain are heavy and measures them;
    - checks that `PATH` catches them the way the project calls them. For one that it cannot catch, such as `./gradlew`, it says so and writes no entry that would look effective;
    - writes the entry, then proves with real runs that a third command waits.
14. **Entries are stored on the machine**, outside the plugin, and apply to new sessions. Another machine needs the skill run again. Running the skill again for the same command updates its entry. An unreadable settings file falls under decision 10, and `xcodebuild` keeps its limit.

## As built

- `harness/hooks/heavy_commands.py` holds the rules, writes the fronts at session start, and has the `add`, `list` and `remove` that the `heavy-commands` skill uses. `heavy_front.sh` is the body of each front, `heavy_path.sh` puts them on `PATH`, `heavy_run.py` holds the slot.
- Fronts are generated in `~/.cache/osyuu-harness/bin/<command>/<command>`, not in the plugin: the skill's entries need a file each, and a plugin update removes the old plugin folder. A front whose plugin folder is gone runs the real command and warns, until the next session start writes it again.
- The line in `CLAUDE_ENV_FILE` runs `heavy_path.sh` before every Bash call. It puts a front's folder first only when that shell's `PATH` has the real command, so `command -v flutter` finds nothing where Flutter is not installed. The hook cannot decide this, because its `PATH` is not the one of the Bash calls. It runs in its own `/bin/sh`, where the options, aliases and functions of the user's shell do not reach it. Cost: about 3 ms per Bash call in zsh and 5 ms in bash (medians of 15 runs of 10, 14 cores, load 4), most of it the start of `/bin/sh`.
- The fronts are shared, so an entry also reaches running sessions, from their next Bash call on.
- The rules are compiled into the front, so a light call starts only `/bin/sh`: about 3 ms more, a heavy one about 51 ms (medians of 20, 14 cores, busy machine).
- `OSYUU_HEAVY_TIMEOUT` sets the limit for one call in seconds. The exit code at the limit is 124.
- The queue is the empty file `slots/queue`. Each call locks the byte whose offset is the time it asked, and the first is the one with no lock before its own. The kernel drops the lock when the process dies, so a killed waiter blocks nobody and leaves nothing behind. Only the first looks for a free slot, every 0.5 seconds, so a freed slot can stay empty that long. A waiter that is stopped (SIGSTOP) is still alive, and holds up those behind it.
- While a call holds a place in the queue or a slot, a message that stderr cannot take at once is skipped, for example when nobody reads a full pipe. The call waits and runs as usual. The `error: ` line of a call that has no result waits for a reader instead, after the slot is given back.
- A call learns that it was ended from HUP, INT, ALRM or TERM, or from the death of its front: `timeout` signals the process group, `alarm` only the front. A SIGKILL to the whole group leaves no message, and a call that never waited prints none.
- The command starts only when the supervisor, the process that watches it, is ready. If the supervisor cannot start, decision 10 applies. If it fails later, it ends the command: running on would mean no slot and no limit.
- When the front dies at once, the message comes just after it. It was in the log file in time in 60 of 60 runs each of `timeout` and `alarm`, at loads between 13 and 31.
- `-exportArchive`, `-exportLocalizations`, `-importLocalizations` and `-enumerate-tests` are heavy: some of them build, and the others were not measured.
- Off switch: an entry `heavy` with no arguments for `xcodebuild`.
- Not ended at the limit: a process that moved to its own process group and whose parent had already exited by then. That is how a tool starts a daemon on purpose. An app that a test left running in a simulator belongs to the simulator (decision 11).
- Without an answer from `ps`, the wrapper asks again for a second, then ends the command and its process group, and keeps asking for the rest. It then misses processes that moved to their own group. With a terminal the command shares the caller's group, so only the command itself is ended.
- In `claude -p`, the notice for a timed-out Bash call says that Claude Code stops it after 10 more minutes in the background. Waiting counts there, so a call may end without its build having run. Read in the notice, not waited for.

## Known issues

Found in review and left as they are.

- rare but severe: while `ps` gives no answer, the supervisor signals the command's pid a second time about 6 seconds later without knowing whether it still exists. If the system gave that pid to another process in between, that one is killed.
- A command whose folder joins `PATH` only inside the Bash call (`export PATH="$PATH:$HOME/flutter/bin"; flutter test`) runs without the queue. Step 5 of the skill then names the wrong cause.
- With a `light` entry for `uv`, a Claude session started from a Bash call finds the front of `uv` first, so its own hooks wait behind builds. The skill recommends `heavy pytest` for `uv`, which avoids it.
- Login shells (`bash -lc`, `#!/bin/bash -l`) go past the queue, because macOS puts `/usr/bin` first on `PATH` again there.
- A SIGKILL that hits only the runner of a waiting call lets the front start the build without a slot.
- After the time limit, the `.xcresult` cannot be read. The text log is not affected.
- A limit so short that it passes before the command has started (about a second, set by hand) ends the call with 143 and no time limit message.
- rare but severe: a command that needs more than 5 seconds to report its start, and does so in the instant in which the supervisor gives up on it, keeps running without a slot or a limit.
- rare but severe: when another process fills the same unread stderr in the instant between the check and the write, a waiting call blocks and holds up everyone behind it.

## Acceptance

- Given two commands holding the slots, when a third starts from another session, then it does not start its build and says that it waits.
- Given that waiting command, when a slot frees up, then it runs and returns the real exit code.
- Given a command that hangs, when 10 minutes have passed, then it and its child processes are gone, the message names the time limit, and the slot is free.
- Given a call that the time limit or something outside ended, when its output goes through `grep -E "error:|failed|passed"`, then the line that says so is still there. The lines about waiting, getting a slot and warnings are not.
- Given a Bash call that is stopped while it waits or runs, then its build has ended and its slot is free.
- Given two scripts that build again and again, when another session asks for a slot, then no build that asked later starts first, also when a waiter was killed with SIGKILL.
- Given a waiting command, when a timeout set around it ends it, then its last line says that it never started and that this is not a hang or a test failure.
- Given a command that had to wait, when a timeout set around it ends it while it runs, then it says how long it waited and how long it ran.
- Given a Bash call that times out, then its command goes on in the background and keeps its slot or its wait.
- Given both slots taken, when `xcodebuild -version` runs, then it answers at once.
- Given a heavy command that starts another heavy one, then both finish while using one slot.
- Given a broken wrapper or settings file, then `xcodebuild` still runs.
- Given the user's own terminal, then `xcodebuild` is the real one.
