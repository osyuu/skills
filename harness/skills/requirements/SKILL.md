---
name: requirements
description: "Settle what to build before building it: restate the goal, interview the user, work out the edge cases, write the spec, hand over the converge command. Load it before any design question or code when the user asks for a feature or a change with more than one obvious result. Triggers: new feature, requirements, write a spec, 需求, 新功能, 規格, 想做一個."
---

# Requirements

Ends with every decision in the project's one spec and the user holding the `converge` command. Write no product code here.

## 1. Restate the goal

In a project with no `CLAUDE.md`, `AGENTS.md` or `CLAUDE.local.md`, say so once and give the user `/osyuu-harness:project-harness`; go on without waiting.

Restate the goal and the problem behind it in your own words, in a message of its own without design questions, and wait until the user confirms it, unless they already ran `/pstack:in-your-own-words`. A misread goal makes every later question look reasonable while it sits on the wrong tree.

Then, only when the ask likely misses what an expert would cover (unstated edge cases, the raw evidence to start from, an outside check), suggest `/pstack:sharpen`; its rewritten prompt becomes grilling's topic. Neither settles a decision.

## 2. Interview

Run `/mattpocock-skills:grilling`. It does not ask for edge cases by itself, so before it ends, read the code and work out the ones that this feature will really meet:

- **Each action** the user can start: what happens when it is started twice, when the user leaves or changes something before it finishes, and when it fails halfway.
- **Each page**: no data or very much, and data that changes while it is open.

Settle those with one sensible result yourself. Put only the real choices to the user, in one table with a recommendation each ("not handled" is one), as one question.

## 3. Write the spec

Write each decision, these cases included, into the project's one spec or design document; create it when the project has none. That document is the only restatement of the rules: a second copy drifts from it.

Mark a decision as the user's only when they made that choice; one that you proposed in a list stays yours, also after they agreed to the list.

Before handing over, read each decision of yours together with every other rule in the spec: when the two leave the user stuck, or lose or change what they entered, it is a real choice, so ask it.

## 4. Hand over

Give the user one line on what was settled, then the exact command from the global rules' Workflow section, with the spec's path filled in, and what it will do. Never start it yourself. Once every decision is in the spec, add one optional line offering `/clear`.
