# Glossary

**Harness**: the `osyuu-harness` plugin. It acts while a session runs: it injects the global rules, gates what a machine can decide, and shows what agents change (agent-watch). Its manifest declares `mattpocock-skills` and `ui-ux-pro-max` as dependencies, so installing it installs them. It does not update or remove plugins.
_Avoid_: using "harness" for the whole repo or for the plugin list.

**Bootstrap**: `bootstrap/install.sh` and what it owns. It syncs a machine to the repo: marketplaces, the plugin list, updates, the statusline, the settings fragment and the shared MCP servers. It turns on `autoUpdate` for the third-party marketplaces so new versions arrive without it; rerunning it updates the listed plugins at once.

**Plugin list**: the `PLUGINS` variable in `bootstrap/install.sh`, the one record of which user-scope plugins a machine should have. Project-scope plugins belong to their project and are only reported.

**Gate**: a hook whose outcome a machine can decide and that is passed by changing one parameter. It never waits for a human.
_Avoid_: check.

**Judge**: a hook that decides whether work is done or good. Out of scope; see `.out-of-scope/judge-hooks.md`.

**Global rules**: `harness/global-rules.md`, the user's working rules for every project, delivered by the harness at session start.
