---
name: heavy-commands
description: "Limit how many heavy build or test commands of a toolchain run at once on this machine, across all Claude sessions. Triggers: heavy command, limit builds, machine overloaded by agents, 重指令, 限制同時編譯, 編譯排隊."
disable-model-invocation: true
---

# Heavy commands

Adds a command to the machine's queue. Two heavy commands run at a time, whichever sessions start them; a third waits. `xcodebuild` is built in.

Arguments: `$ARGUMENTS` (the toolchain or command; without one, look at what this project builds and tests with).

The script does every write. Never edit the settings file yourself:

```sh
uv run --script "${CLAUDE_PLUGIN_ROOT}/hooks/heavy_commands.py" list
uv run --script "${CLAUDE_PLUGIN_ROOT}/hooks/heavy_commands.py" add <command> heavy|light [argument...]
uv run --script "${CLAUDE_PLUGIN_ROOT}/hooks/heavy_commands.py" remove <command>
```

- `heavy`: a call waits when one of its arguments is in the list, and passes otherwise.
- `light`: a call passes when one of its arguments is in the list, and waits otherwise.

An argument counts only as a whole word: `test` matches `flutter test`, not `flutter test-x`.

For `uv`, list what is heavy (`add uv heavy pytest`). With a `light` entry the `uv run` calls above wait for a slot too, so `remove` can take as long as the builds ahead of it.

## Steps

1. **Find the candidates.** Read how the project builds and tests: scripts, CI, docs, `CLAUDE.md`.
2. **Measure each one** in a real run. Sample the whole machine, since daemons and simulators work outside the command's own processes. On macOS: `top -l 2 -n 0 -s 5 | grep 'CPU usage' | tail -1`, once before and several times during the run. Heavy means that it keeps several cores busy for more than about 10 seconds. Leave out anything that is meant to keep running, such as a dev server or a watcher: it would hold a slot, and be ended after 10 minutes.
3. **Check that `PATH` catches it** the way the project calls it. Run `type -a <command>` in a Bash call and read the scripts that call it. An alias, a shell function, an absolute path, `xcrun <command>` and `./gradlew` all go past the queue. When the project calls it in such a way, say so, write no entry and stop.
4. **Write the entry.** Use `heavy` when a few subcommands build, and `light` when a bare call builds. The command that the agent types is the one to list; a listed command that it calls does not queue again.
5. **Prove it.** `command -v <command>` must print `~/.cache/osyuu-harness/bin/<command>/<command>` (with the home folder written out); when it does not, this session started without the queue, so continue in a new one. Start three real heavy calls at once as background Bash calls, each in its own copy of the project when the tool locks its build folder. The third must say on stderr that it is waiting for a slot, then run and return its real exit code. While two run, a light call must answer at once. When any of this fails, `remove` the entry and report what happened.

Report the measurements, the entry, the output of the third call and these three facts: the entry holds on this machine only, it applies to every session that started with the queue, from its next Bash call on, and `remove` takes it back.
