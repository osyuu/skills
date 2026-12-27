# Glossary

**Harness**: the `osyuu-harness` plugin. It acts while a session runs: it injects the global rules, gates what a machine can decide, shows what agents change (agent-watch), and keeps their temporary files under a size limit (reclaimer). Its manifest declares `mattpocock-skills` and `ui-ux-pro-max` as dependencies, so installing it installs them. It does not update or remove plugins.
_Avoid_: using "harness" for the whole repo or for the plugin list.

**Bootstrap**: `bootstrap/install.sh` and what it owns. It syncs a machine to the repo: marketplaces, the plugin list, updates, the statusline, the settings fragment and the shared MCP servers. It turns on `autoUpdate` for the third-party marketplaces so new versions arrive without it; rerunning it updates the listed plugins at once.

**Plugin list**: the `PLUGINS` variable in `bootstrap/install.sh`, the one record of which user-scope plugins a machine should have. Project-scope plugins belong to their project and are only reported.

**Gate**: a hook whose outcome a machine can decide and that is passed by changing one parameter. It never waits for a human.
_Avoid_: check.

**Temporary area**: a session's scratchpad or a background job's `tmp`. Only what may disappear at any time goes in; what is worth keeping, unpushed work included, belongs elsewhere from the start.
_Avoid_: using it for `/tmp` as a whole, or for worktrees outside these two places.

**Reclaimer**: the process that `harness/hooks/reclaim.py` starts in the background. It deletes the least recently used large items when the temporary areas together exceed the ceiling, without looking at their content, and touches nothing else but the git registration of a worktree that it deleted. It is housekeeping, neither a gate nor a judge; the spec is `docs/design/disk-reclaim.md`.

**Judge**: a hook that decides whether work is done or good. Out of scope; see `.out-of-scope/judge-hooks.md`.

**Global rules**: `harness/global-rules.md`, the user's working rules for every project, delivered by the harness at session start.
