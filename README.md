# skills

English | [日本語](README.ja.md) | [繁體中文](README.zh-TW.md)

Osyuu's personal Claude Code skill marketplace.

The method comes from two upstreams. Requirements interviews use `grilling` from [`mattpocock-skills`](https://github.com/mattpocock/skills), and the conclusions go into the project's spec. Implementation uses `poteto-mode` from [`pstack`](https://github.com/cursor/plugins/tree/main/pstack); each round is reviewed with the built-in `/code-review`, and pstack's `interrogate` checks the result against the spec at the end. The `converge` skill strings them into one loop. The Workflow section of `harness/global-rules.md` says which does what.
**This marketplace holds only what the upstreams lack, or what has to be adapted to one's own projects.**

## Install

```sh
git clone https://github.com/osyuu/skills <any path>
sh <any path>/bootstrap/install.sh
```

There is one list of plugins: `PLUGINS` in `bootstrap/install.sh`. The script installs the missing ones, updates the installed ones and lists any that are not on the list. `osyuu-harness` declares `mattpocock-skills` and `ui-ux-pro-max` as dependencies, so installing it alone brings them in too. Details are in [`bootstrap/README.md`](./bootstrap/README.md) (Traditional Chinese).

## Hooks (`osyuu-harness`)

| | |
|---|---|
| `git_gate` | Refuses a commit message that does not follow Conventional Commits and says how to fix it. When the repo sets `git config --local osyuu.commitPattern`, the subject must match that regex instead (a broken or non-UTF-8 regex is refused too). When it cannot tell which repo a commit lands in, it accepts a message that follows Conventional Commits or matches the regex of any possible repo. It lets all other git through, force pushes and `reset --hard` included; [`git-gate-destructive-actions.md`](./.out-of-scope/git-gate-destructive-actions.md) says why |
| `agent_model_gate` | Sub-agents never run Fable: refuses one that names it, and one that names no model or is a fork while the main conversation runs Fable, and says how to fix it |
| `session_context` | Injects the global rules (`harness/global-rules.md`) when a session starts |
| `reclaim` | Keeps agents' temporary areas (session scratchpads and background jobs' `tmp`) under 30 GB in total. When a session starts and after Bash commands, at most once per 30 minutes, a background process deletes the least recently used items of 100 MB or more, without asking. It keeps what is in use or was used within 2 hours, and does not look at content: unpushed work in a git repository there goes too. When a deleted item was a git worktree, its registration in the main repository is cleared, and its branch stays. Worktrees anywhere else are never touched. Log: `~/.cache/osyuu-harness/reclaim.log`. Preview: `uv run --script harness/hooks/reclaim.py --dry-run` |
| `heavy_commands` | Lets at most two heavy commands run at a time on the machine, counted over all Claude sessions; further ones wait and say so. When a session starts, it puts folders first on the `PATH` of its Bash calls that catch `xcodebuild` and the commands you add with the `heavy-commands` skill, each only where the command is installed. Calls that build nothing (`-version`, `-list`) pass at once. 10 minutes after a command got its turn, it and its child processes are ended with exit code 124; for a longer limit on one call, set seconds: `OSYUU_HEAVY_TIMEOUT=1800 xcodebuild ...`. When the queue itself fails, the command runs without it and a warning is printed. Your own terminal is not affected, and `xcrun xcodebuild` and absolute paths go past it. Turn it off: `uv run --script harness/hooks/heavy_commands.py add xcodebuild heavy`; back on: `uv run --script harness/hooks/heavy_commands.py remove xcodebuild`. After uninstalling the plugin, delete `~/.cache/osyuu-harness` and `~/.config/osyuu-harness` |

A hook is a gate, never a judge. [`.out-of-scope/judge-hooks.md`](./.out-of-scope/judge-hooks.md) draws the line.

## Rules loaded by file (`harness/rules/`)

| | |
|---|---|
| `ui-layout.md` | Lay out UI with layout components first, then with relations such as anchors, and with hard-coded coordinates only as a last resort. Loaded only when Claude reads or writes UI files; `install.sh` links it into `~/.claude/rules/` |

## Skills (`osyuu-harness`)

| | |
|---|---|
| `project-harness` | Maintains each repo's personal `CLAUDE.local.md`: gathers Facts from the repo's files (verification steps, architecture boundaries), proposes where you differ from the team's conventions (Overrides), and records Lessons with evidence. It shows a diff of each section and writes only what you approve; Notes are your own and never touched. Started only by you: `/project-harness`, `/project-harness lesson` |
| `requirements` | Settles what to build before anything is built: restates the goal, interviews you with `grilling`, works out the edge cases, writes the spec and gives you the `converge` command. Claude loads it by itself when you ask for a feature |
| `converge` | Builds what a spec says, then reviews and fixes until no Important bug is left. It states what counts as Important, when the work has converged and when to stop and ask. It only connects the upstream skills and does not copy their methods. Left alone, it resumes on a heartbeat, and logs and reports what blocks it. Started only by you, with all three typed together: `/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>` |
| `heavy-commands` | Adds a command of another toolchain to the queue of `heavy_commands`: finds and measures the heavy ones, checks that `PATH` catches them the way the project calls them, writes the entry and proves with real runs that a third command waits. The entry holds on this machine only. Started only by you, in the project that has the problem: `/osyuu-harness:heavy-commands` |

Retired skills are deleted; the commit that deleted each one names its replacement.

## Agents (`osyuu-harness`)

| | |
|---|---|
| `opus-5-5` | Pinned to Claude Opus 5.5, since the `opus` alias follows the newest version. By default `interrogate` uses two of them and one Sonnet. To override that on one machine, write an `interrogate reviewers` line in its `~/.claude/rules/pstack-models.md`; delete the line to return to the default |

## See what agents change (`osyuu-harness:agent-watch`)

`/osyuu-harness:agent-watch` opens a pane that works like the git view of an IDE: one sentence of intent per task, the files it changed below, and a diff when you click a file. While an agent works, the short name `/agent-watch` opens it at once, without queueing. It only shows; it blocks nothing and tells the model nothing.

- Haiku writes the intent from the diff, marked "AI", and only while the pane is open. The content of secret files is never sent.
- A change whose author is unclear is listed as such, never guessed. The design document lists the known blind spots. The most common one: while a command of a single agent runs, files that you change yourself are counted as its own.
- Records stay in the plugin's own folder and are deleted after 7 days. For secret files, binaries and files over 1 MB, only the fact that they changed is recorded.
- It comes with `osyuu-harness` and has no switch of its own.
- Tests: `claude plugin test harness`, and `node --test harness/tests/agent-watch/real-git.mjs`, which runs the same scenarios against real git.

## Design documents (`docs/design/`)

| | |
|---|---|
| `rules-inventory.md` | Classifies every rule in `global-rules.md`: why it exists (World / Patch / Binding) and which layer it belongs in. A Patch corrects a bad habit of the model and may be unnecessary after a model change |
| `rules-ab-eval.md` | **On hold, not implemented.** A measuring tool: run the same set of trap tasks several times under two versions of the global rules, score them and compare, to tell whether a Patch rule still has an effect. It covers the global rules, not a project's harness. Take it up again **when a new model is released** or when unsure about a rule |
| `converge.md` | Where the `converge` skill comes from: its sources, the reason for each decision, the trials, and what is not tested yet. Read it before changing the workflow |
| `project-harness.md` | Spec of the `project-harness` skill |
| `agent-watch.md` | Spec and design of `agent-watch` |
| `git-gate-autonomy.md` | Why `git_gate` no longer stops dangerous git actions: an `ask` halts an unattended loop, and auto mode already has such rules. With a replay of past records and test results |
| `disk-reclaim.md` | Spec of the `reclaim` hook: what it may delete, what it always keeps, and the alternatives that were rejected |
| `agent-cpu.md` | Spec of the `heavy_commands` hook and the `heavy-commands` skill: what overloaded the machine, what was tried, and why it limits the number of commands instead of the load |
| `shift-left.md` | Finding mistakes earlier: when a kind of mistake appears for the second time, suggest `/pstack:correct` to turn it into a check. A table of failure cases was replayed on past bugs and not adopted; the data is in `shift-left-replay.md` |
| `paper-2609-patterns.md` | Goes through the harness design patterns of arXiv 2609.00006 and decides on each for osyuu-harness: drops what Claude Code already has, and records the conclusion and the conditions to reconsider for the rest. Also records two things found along the way: `CLAUDE.local.md` displacing `AGENTS.md`, and what a hook's `ask` does in bypass mode |

## Before you use it

Updates arrive by themselves: `install.sh` turns on `autoUpdate` for third-party marketplaces, which pulls the new version within ten minutes of the first message in an interactive session. To update at once, rerun `install.sh`. A skill's full text is taken into the conversation when it is invoked, so an update takes effect only in a new session or when the skill is invoked again.
