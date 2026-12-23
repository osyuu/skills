# Shift left rules: interrogate findings

`/pstack:interrogate`, 2026-12-23, on the uncommitted rules, spec, inventory and README against `4c27ff6`. Two adversaries (opus medium, session model); the fable seat was not used because `agent_model_gate` refuses it. They ran 16 headless Sonnet probes with the new rules or, as a control, the old ones. The main session checked every finding against the transcripts and history. All four were fixed in the wording the same day. The failure table that finding 1 and parts of Held describe was then dropped after the replay test (`shift-left-replay.md`).

| # | Problem | Evidence | Fix | Found by |
|---|---|---|---|---|
| 1 | The agent asks the user to confirm every drafted row, even one such as "closes the picker: no change". | 2 of 2 probes | Settle rows with a single sensible result, ask about the rest | 1 |
| 2 | `/pstack:correct` is not suggested when the first occurrence is only in the git log. | 1 of 3 probes | Say where to look | 2 |
| 3 | The spec said the `set -e` abort in `install.sh` was patched three times. Only the settings and rules-link guards followed an abort; the MCP guard came with its step. Commit `1551976` carries the same error and stays as it is. | git history | Reword | both |
| 4 | The spec said pstack covers nothing before code. One design principle asks what a rerun or a crash does. | pstack 0.15.51 | Narrow the claim | 2 |

## Held

- All 5 new-rule requirements probes put the table in the one spec before any code; neither control did.
- The one small-fix probe skipped the table.
- All 3 stage 3 probes marked each finding as on the table or missed by it.
- In all 3 team-repo probes the added checks stayed in untracked files; the control edited the shared `CLAUDE.md`.

## Not tested

Whether stage 2 starts with failing tests, a full `interrogate` run under the new rules, and whether the table reduces missed states. The replay test covered the last one.
