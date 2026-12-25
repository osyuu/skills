# A failure table in every stateful spec

**Partly reopened 2026-12-25**, see the last section. The table described here stays rejected.

The rejected rule: for a change with state, async work or several steps, the spec carries a table before any code (event × current state → expected result → how it is checked), whose rows drive the tests and the review.

## Why this is out of scope

- **No measurable gain.** Five past bugs were replayed from the code before each one was introduced. Specs written under the existing rules named the state that later broke in 9 of 10 runs, with the table in 10 of 10, and one of those only in part. Two runs per bug cannot tell that from chance. Reading the code and writing a spec did the work. Method and scores are in `docs/design/shift-left-replay.md`.
- **It has a cost.** The rule loads in every session of every project, and in both probes that checked, the agent asked the user to confirm rows with only one sensible result.

## Conditions to reconsider

Several bugs reach review or users although a spec was written first and did not name the state that broke.

## Reopened in a smaller form

The condition above was met. The spec for comparing two versions in ProtoPick (Q141-Q147) was written first, from four questions to the user, and named none of these states: the latest version changes under an open page, the owner leaves or chooses again while a continue is pending, a second continue starts during the first. Most of the seven Important findings in the first two review rounds came from them, and one root cause took two rounds.

The replay had not shown this. It used one short, focused task per bug, which its own limits call easier than a long session.

What the global rules ask for now is smaller: name the cases while settling the requirements, without the event × state format, and ask the user only about real choices, which answers the cost above. Replayed on the same feature on 2026-12-25, from the code before it was built and with the user's four answers (Opus 5.6, headless, spec only; scored by the author of the rule, who knew which was which):

| State that review had found | Old rules, 2 runs | New rules, 3 runs |
|---|---|---|
| The latest version changes under an open page | 1, in part | 3 |
| An earlier version on show stays as it is | 0 | 3 |
| A second continue during the first | 0 | 3 |
| The user leaves while a continue is pending | 0 | 1, in part |

The first of the three new runs used a looser wording, a plain list of examples; the other two go through each action and each page, as the rule does now. The last state is still mostly missed and left to review. The number of questions to the user did not clearly change. The rule's examples come from this very feature, so the result favors it. **Check it on the next feature built with `converge`**: count the Important findings whose state the spec should have named. If they are still most of them, the rule does not work; drop it or change the method.

## Prior requests

- Raised while bringing "shift left" into the agent workflow. Written, reviewed with `interrogate`, replayed, then dropped before it was pushed.
- 2026-12-25: added to the global rules in a smaller form, at first without reading this file. The user pointed out that shift left had not been done for the time before code.
