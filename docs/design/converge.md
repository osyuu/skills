# Converge: sources and decisions

Why the `converge` skill and the two-stage Workflow in `harness/global-rules.md` look the way they do. Read this before changing either. The rules themselves live only there.

## Sources

| Source | Taken | Left out |
|---|---|---|
| Boris Cherny, how he uses Claude Code today: <https://x.com/bcherny/status/2135821781680509089> | State the goal, not the steps. Keep a repeatable process in a skill. Give the agent a way to check its work. Involve the user in key decisions only. | Moving all work to the cloud, and Projects: see Open. |
| Google, 70 tips of 2026: <https://x.com/NewsFromGoogle/status/2135763894199050439> | Turn a prompt that is typed again and again into a skill that one command starts. | The rest describes product features. |
| Claude Code docs, local code review: <https://code.claude.com/docs/en/code-review-local> | Important means that the change adds the bug or makes it worse. Pre-existing bugs and nits do not hold up the work. | It does not say how to treat a rare trigger. |
| Anthropic, how the Claude Code team does code review: <https://claude.dev/blog/solving-code-review-at-anthropic/> | Step back after three rounds. After the first rounds, review only the new diff. | Its GitHub automation. |
| The user's own loops in ProtoPick, up to 13 rounds | Small findings never run out, so "no findings" cannot be the goal. | |

The first two were pasted into the session that designed this; their links were not opened. The last two were read through a sub-agent's summary.

## Decisions, with what they rest on

- **A rare trigger is logged, never Important.** Tried the other way first: "cannot be undone" counted even when rare. The fix of one such issue (ProtoPick I44) passed the whole gate and brought in two new severe bugs, so the exception was dropped. Security holes keep it, since an attacker looks for rare situations.
- **Stop when a root cause appears twice.** In ProtoPick's v2.1 review, half-finished actions came back round after round from round 7 until one shared record replaced the patches. In the trials below, the rule stopped two runs, and a design change ended the repetition in the one that went on.
- **`/code-review` each round, `interrogate` once.** The first is a single reviewer and reads only the diff. The second checks the spec by running the change. In the small trial, `interrogate` found a minor bug that `/code-review` had missed.
- **Three commands in one message.** `poteto-mode` and `interrogate` can only be started by the user; a skill that calls them is refused. Claude Code expands skills stacked at the start of a message typed in the terminal, but not with `claude -p`.
- **The lead rates every finding itself, and reports what it lowered.** In a blind test, two reviewers found a bug that undoes what the user just did and called it minor. The lead also has a reason to lower ratings: it wants to finish.
- **A skill, not a rule or a Workflow script.** The global rules load in every session, and this is needed only while building. A Workflow script would enforce the round limit, but it cannot ask the user halfway, and its prompts would copy the upstream method. Reconsider it when an agent goes past the limit or reports convergence without a clean review.
- **Reviewers: two on Opus 5.5, one on Sonnet 5.6.** The user finds Opus 5.6 costly and prone to wander. One blind run each on a version with four known bugs: Opus 5.5 found about 2.5 with 106k tokens, Opus 5.6 found 3 with 173k, and each found one that the other missed. Neither wandered. One run each is a hint, not a measurement.
- **Heartbeat.** It helps when a session stops early or waits for work that never reports. It does not help while a confirmation box is open, so `converge` runs the gate and the app once before building.
- **Edge cases are settled with the requirements.** Neither `grilling` nor pstack's `tdd` asks for them: `tdd` is for bug fixes and keeps a test to the one bug. So they first came up in review, round after round. The agent settles the obvious ones and asks about the real choices in one question; a case ruled out there is not raised again. A similar rule had been rejected before: `.out-of-scope/failure-table.md` says why it came back and how to check it. A full checklist in `converge` was rejected: it would bring back the endless small findings.
- **A missing `verify` skill is reported, not required.** Without one, each run works out again how to use the app. Making one takes time and only the user can start it, so a small change must not wait for it.
- **A time limit for slow commands.** An agent ran ProtoPick's full mutation test for hours without asking, by the user's account; the project guide asked for that command. Narrowed to the changed code, it took 53 seconds. The rule is in the global rules, since that run was not under `converge`. It is prose, so the project's own command should be narrow by default too.
- **"What the user cannot keep track of" holds three rules.** Old and new rules were compared on four small tasks, one run each. Naming what stays behind made a difference: the old rules left a git hook in one clone, with no setup step and no word on removing it. The time limit made none there, and stays because of the run above. Deciding what is easy to change was not tested; it is the user's principle. Two rules were dropped: rereading known issues, which happened without a rule, and using the result the way a user would, which the agent did not follow in either code task and which `converge` asks for anyway.

## Trials (2026-12-25)

| Trial | Result |
|---|---|
| ProtoPick I44, a fix of a rare issue, under earlier rules | Stopped in round 1: root cause seen twice. Fix dropped. |
| ProtoPick, comparing two versions, under a longer draft of these rules | Converged: 4, 3 and 1 Important findings in three rounds of `/code-review`, then none from `interrogate`. The last one was lowered. |
| A small command-line tool, with the `converge` skill itself | Converged in about 9 minutes with no question to the user. Both Important findings were lowered as rare. |

## Not tested yet

- `converge` itself through a round of fixes; the ProtoPick run followed a separate document.
- A heartbeat that wakes a stalled session: neither trial stalled.
- The limit of three rounds.
- An overnight run.

## Open

- **Does the edge case step work?** Tried on one feature only, the one its examples come from. Each `converge` report gives "n of m" Important findings whose state the spec should have named. Few: shift left works. More than half on a feature: change the method, starting from `.out-of-scope/failure-table.md`. Add each feature's numbers here:

  | Date | Feature | n of m |
  |---|---|---|

- **Projects**: try them with threads on the user's own machine first. A cloud thread does not read the repo's hooks or this harness, and needs the Claude GitHub App on each repo. Do not give it access to this repo while a push to `main` reaches every machine.
- A `verify` skill for each app, made with `/pstack:create-verification-skill`.
- **Scheduled routines**: not now. The user works alone, so a week without changes would give an empty report. Asked what to do next, an agent already puts a severe known issue first. Reconsider for a project with real users, for error logs or vulnerable dependencies.
