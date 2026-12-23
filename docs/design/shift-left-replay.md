# Replay test of the failure-table rule

Run 2026-12-23. Result: **inconclusive by the thresholds fixed beforehand**. The user dropped the rule; see `.out-of-scope/failure-table.md`.

## Method

Five bugs the user had already fixed in a team repo, each replayed from the code just before the commit that introduced it, without git history. An agent (Opus 5.6, headless) read the code and wrote the spec for that piece of work, no code. Old rules (`4c27ff6`) against the new ones, two runs each, 20 runs. Two judges scored shuffled specs without knowing the rules used: 2 names the state that broke and the right result, 1 names it without the result, 0 absent. They agreed on every score.

| Bug: state that broke | Old rules | New rules |
|---|---|---|
| 1. Completion page with no rewards | 2, 2 | 2, 2 |
| 2. Chat reopened during its close animation | 2, 2 | 2, 2 |
| 3. Remote icon loading or failed on a pooled card | 2, 2 | 2, 2 |
| 4. Red dot left on a recycled shop item | 2, 2 | 2, 1 |
| 5. Room with no stamina stake | 2, 0 | 2, 2 |

Thresholds: keep if the new rules score 2 on at least 3 bugs and beat the old on at least 2; drop if they beat the old on none. They beat the old on one (5) and trail on one (4).

## Reading

- The old rules already named the state in 9 of 10 specs. Reading the code and writing a spec found these states; the table added nothing measurable. Two runs per cell cannot separate bugs 4 and 5 from chance.
- The test cannot show a gain where the old rules score near the maximum.

## Limits

- Five bugs, chosen because their commit messages state the cause. The tasks were reconstructed from commits, and one short, focused task is easier than a long session.
- The table's format may have hinted at the rules used.
- Only the spec was scored, not whether the code or the review followed it.
