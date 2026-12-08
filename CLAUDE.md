# skills

Osyuu's personal Claude Code marketplace. It holds only what `mattpocock-skills` lacks; methodology always comes from mattpocock, never copied here. Rejected paths live in `.out-of-scope/`.

## New machine

`bootstrap/` sets up a machine: marketplaces, the plugin list, the statusline, the settings fragment. On a new machine, clone and run `sh bootstrap/install.sh`. Details in `bootstrap/README.md`.
**The user's global rules live in `harness/global-rules.md`**, injected at session start by `session_context`; machines get them by rerunning `bootstrap/install.sh` (it refreshes marketplaces, then updates), so only what is pushed reaches them. `~/.claude/CLAUDE.md` stays machine-local. The hook's `additionalContext` is capped at 10,000 characters.

## Hooks

Terms are in `GLOSSARY.md`: **harness** is the runtime plugin, **bootstrap** syncs the machine. `harness/` is the `osyuu-harness` plugin. **A hook is a gate, never a judge**: before adding or changing a hook, read `.out-of-scope/judge-hooks.md`.

## Environment facts (findable, but expensive)

- **Changes apply only to new sessions**: a skill's full text is pulled into the conversation when invoked and never refreshed.
- **Plugin updates run only by hand** (rerun `bootstrap/install.sh`), and track git HEAD, not `metadata.version`.
- **`harness/.claude-plugin/plugin.json` declares no `version`** on purpose: with one declared, the install cache is keyed by it (`cache/osyuu/osyuu-harness/<version>/`), and whether an unbumped version still updates is unverified. Without it, updates track the commit.
- **A never-invoked skill shows in the list as a bare name with no description**: a `skillUsage` score of 0 in `~/.claude.json` loses its description to the list budget. The key is the qualified name; bare names and file reads do not count.
