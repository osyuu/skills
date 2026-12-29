---
name: converge
description: "Build what a spec says, then review and fix it in a loop until no important bug is left. Triggers: converge, build the spec until it converges, 依 spec 做到收斂."
disable-model-invocation: true
---

# Converge

Build what the spec says and leave the branch with no Important bug. How to split the work, test it and commit it is yours to decide.

Arguments: `$ARGUMENTS`, the spec (a path, with sections or decision IDs) and any limits. Without a spec, ask for one: this skill settles no requirements.

Only the user can start `poteto-mode` and `interrogate`, so all three are typed in one message:

```
/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>
```

When either one's instructions are not in this conversation, give the user that line and stop before building. Do not read them from disk or imitate them.

Starting this asks for commits on a feature branch. It never covers a push, a merge or a tag.

## Start

Text that you write between tool calls may never be shown to the user. What they must see goes in the message that ends a turn, in full, also when you wrote it before.

Look for a `verify-<app>` skill in the project (`.claude/skills/`). The message that ends your first turn, with the first build agent or review running in the background, holds:

- the goal in one line, and what you started;
- when the project has a screen or a service and no such skill: that it has no `verify` skill, that `/pstack:create-verification-skill` makes one, which only the user can start and which is needed once per project, and that you go on without it. Repeat it in the report;
- any open question that matters, with its options.

## Tools

- **Build** with pstack's `poteto-mode`. Before each review, run the project's gate and use the change the way a user would, through the project's `verify` skill when it has one.
- **Review each round** with `/code-review medium`: the whole branch first, then only what changed since.
- **Review against the spec** with pstack's `interrogate`, once, when `/code-review` finds nothing Important. `/code-review` is not given the spec. Afterwards review only the fixes and rerun its repros.

## Important

All three hold:

1. The change adds the bug or makes it worse.
2. A real user would likely or occasionally hit it.
3. It blocks a main flow, crashes, loses or corrupts work, leaves a wrong state that the user cannot undo, or puts wrong content in a deliverable.

A security hole that the change adds and an attacker can trigger is Important however rare. The project's `REVIEW.md` may refine this. Reviewers often underrate a bug that undoes what the user just did, so look at the minor ones too.

You want to finish, so you do not rate alone. Each round, give one fresh agent all findings that the reviewer or you would call Important. It gets the three conditions, what the product is and who uses it, and for each finding the steps that the user takes to reach it, the result and the repro. It may read the code, since your steps can miss a more common way in. Do not tell it any rating, or what you hope for. It answers for each finding how a user gets there, what they lose, which conditions hold, and the verdict. That verdict stands, up or down, unless you log a fact that it did not have.

A case that the user decided not to handle is not a finding, unless it is such a security hole. A decision that the agent made, in the spec or in the log, is no such defence: when its result meets all three, it is Important. Tell `interrogate` which decisions are the agent's, as claims to break and not as intent.

Reproduce an Important finding before fixing it. Log everything else in the project's known issues, one line each, and mark a rare one with a severe effect `rare but severe`, for the user to read before a release. Small findings never run out: do not fix them here or loop on them.

## End

- **Converged**: the review after the last fix has no Important finding, and every repro passes.
- **No round limit**: while a review finds something Important, fix it and review again. The number of rounds is never a reason to stop, to ask or to lower a rating.
- **A root cause that appears a second time**: do not patch again. Have the first finding rated anew. When it is not Important, take its fix back and log it; when it is, change the design. Choose what you would recommend, log why, carry on, and list it in the report.
- **Ask only** about a choice that matters and that the spec leaves open, also when a design change brings it up: one that is hard to take back, touches the user's data, or changes what the product does in a way the user would want to choose.
- **Any other gap in the spec**: choose, log the choice, and list it in the report. Do not stop for it.

## Unattended

The user may be asleep. Nothing here may wait in silence.

- **Before building**, settle what would stop the run later: ask the open questions that matter, and run the gate and start the app once, so that a permission or a hook shows itself while the user is still there.
- **Heartbeat**: schedule a recurring prompt in this session, every 30 minutes, in plain words: read the log; when work is under way, do nothing; when it stalled, go on from the log; when it converged or stopped, cancel the heartbeat.
- **Blocked by a hook, a permission or an error**: change what the message asks for, such as a commit subject. Do not get a denied action done another way. When the same block comes back, log it and go on with work that does not need it.
- **A question that has to wait for the user** (see End): log it with a recommendation, send it as a push notification at once when that tool exists, finish what does not depend on the answer, then stop.
- **When it converges, or nothing is left that can go on**, write the state in the log and send the user a push notification when that tool exists.

When another session planned this work, send it the questions and the result with `SendMessage` and do not ask here too: a question asked in two places gets two answers.

Keep a log in an untracked file beside the spec, so the state survives `/clear`: each round's range, Important findings reported and reproduced, ratings lowered and why, and root causes.

Report whether it converged, the commits, what you did about each repeated root cause, each finding that a reviewer rated Important and that was lowered, with the reason, what else was logged, what no run covered, what `interrogate` found that `/code-review` had missed, and how many of the Important findings no sentence of the spec decides, as "n of m" with each state. A bug that breaks a written sentence is a mistake in the build and does not count in n, also when the spec did not name what triggers it. When that is more than half, tell the user that the edge case step of the requirements stage did not work here, and to bring this report to a session in the `osyuu/skills` repo, to change the method.
