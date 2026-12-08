# Glossary

**Harness**: the `osyuu-harness` plugin. It acts while a session runs: it injects the global rules and gates what a machine can decide. It does not install, update or remove plugins.
_Avoid_: using "harness" for the whole repo or for the plugin list.

**Bootstrap**: `bootstrap/install.sh` and what it owns. It syncs a machine to the repo: marketplaces, the plugin list, updates, the statusline and the settings fragment. Rerunning it is how a machine gets new versions.

**Plugin list**: the `PLUGINS` variable in `bootstrap/install.sh`, the one record of which user-scope plugins a machine should have. Project-scope plugins belong to their project and are only reported.

**Gate**: a hook whose outcome a machine can decide and that is passed by asking a human or changing one parameter.
_Avoid_: check.

**Judge**: a hook that decides whether work is done or good. Out of scope; see `.out-of-scope/judge-hooks.md`.

**Global rules**: `harness/global-rules.md`, the user's working rules for every project, delivered by the harness at session start.
