# skills

Osyuu's personal Claude Code marketplace. It holds only what `mattpocock-skills` lacks; methodology always comes from mattpocock, never copied here. Rejected paths live in `.out-of-scope/`.

## New machine

`bootstrap/` is the single source of truth for the global environment: marketplaces, the plugin list, `~/.claude/CLAUDE.md`, the statusline, the settings fragment. On a new machine, clone and run `sh bootstrap/install.sh`.
**`~/.claude/CLAUDE.md` is a symlink back to `bootstrap/CLAUDE.md`**: editing it edits this repo, and it reaches other machines only once committed. Details in `bootstrap/README.md`.

## Hooks

`harness/` is the `osyuu-harness` plugin. **A hook is a gate, never a judge**: before adding or changing a hook, read `.out-of-scope/judge-hooks.md`.

## Environment facts (findable, but expensive)

- **Changes apply only to new sessions**: a skill's full text is pulled into the conversation when invoked and never refreshed.
- **`/plugin update` runs only by hand**, and tracks git HEAD, not `metadata.version`.
- **A never-invoked skill shows in the list as a bare name with no description**: a `skillUsage` score of 0 in `~/.claude.json` loses its description to the list budget. The key is the qualified name; bare names and file reads do not count.
