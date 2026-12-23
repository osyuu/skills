# A failure table in every stateful spec

The rejected rule: for a change with state, async work or several steps, the spec carries a table before any code (event × current state → expected result → how it is checked), whose rows drive the tests and the review.

## Why this is out of scope

- **No measurable gain.** Five past bugs were replayed from the code before each one was introduced. Specs written under the existing rules named the state that later broke in 9 of 10 runs, with the table in 10 of 10, and one of those only in part. Two runs per bug cannot tell that from chance. Reading the code and writing a spec did the work. Method and scores are in `docs/design/shift-left-replay.md`.
- **It has a cost.** The rule loads in every session of every project, and in both probes that checked, the agent asked the user to confirm rows with only one sensible result.

## Conditions to reconsider

Several bugs reach review or users although a spec was written first and did not name the state that broke.

## Prior requests

- Raised while bringing "shift left" into the agent workflow. Written, reviewed with `interrogate`, replayed, then dropped before it was pushed.
