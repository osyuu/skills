# Global rules inventory

Classification of every rule in `harness/global-rules.md`, as of 2026-12-21. The Patch rows are what the A/B eval (`rules-ab-eval.md`) would check; the eval is paused, see its When to resume.

**Settled without a comparison**: the user decided on 2026-12-21 to keep every trial edit below, so none waits for the eval. All are in `main` (merge `7a1dbfa`).

## Classes

Two independent axes. **Class** says why a rule exists and how it ages. **Layer** says where it belongs: Global (every project, every machine), Project (the repo's own `CLAUDE.md`), Machine (one machine only), or delete.

Class:

- **World**: the user's preferences, environment facts, team conventions. Independent of model capability. Keep.
- **Patch**: corrects a model tendency. May stop mattering as models improve. Revisit when a new model ships; delete when a comparison shows no effect.
- **Binding**: names a specific plugin or skill. Ages with plugin releases, not models. Candidate to move into the owning plugin's docs, leaving one pointer line here.

The classification is the author's judgement, not measured.

## Inventory

### About the user / Toolchain
| Rule | Class | Status | Layer |
|---|---|---|---|
| Flutter and iOS are primary stacks | World | keep | Project: each repo states its own stack; delete from global |
| Python always via uv, no pip | World | keep | Global |
| A new language adds one pointer line | World | keep | Global |

### Communication
| Rule | Class | Status | Layer |
|---|---|---|---|
| Replies in Traditional Chinese; code and terms in English | World | keep | Global |
| Reasoning in English | Patch | rationale ("model's home language") dropped, rule kept. `2b4edab` | Global |
| Agent-consumed documents in English | Patch/World | reworded shorter, rule and list kept. `2b4edab` | Global |
| Chinese trigger words in `description` | World | keep | Global |

### Honest reporting
| Rule | Class | Status | Layer |
|---|---|---|---|
| Failures reported as failures, with output; skipped steps named | World | kept, merged into rule 1 of the slim version | Global |
| No implied pass without a run | Patch | merged into slim rule 2 | Global |
| Coverage never asserted (negative and positive) | Patch | condensed into slim rule 2 | Global |
| "What I ran" and "this is correct" are two sentences | Patch | removed | Global |
| Everything through your hands is yours | Patch | removed. If self-endorsement shows up, re-add: "Do not declare your own change correct; state what you ran and leave the verdict to someone uninvolved." | Global |
| Claims about code behaviour are judgements | Patch | removed | Global |
| No assurance words; tables and check marks count | Patch | removed. Candidate home: `interrogate`-type review skills | Global |
| Say whether an uninvolved party reviewed | World | kept as slim rule 3 | Global |
| Relay a review's coverage list | Patch | condensed into slim rule 3 | Global |
| Facts without a verdict are not neutral | Patch | removed | Global |

Section status: settled, `d2c7dee`.

### Comments
| Rule | Class | Status | Layer |
|---|---|---|---|
| Project convention wins; a check's thresholds win over prose | World | keep | Global (it is the rule that hands off to the project layer) |
| Comments are written for humans | Patch/World | slimmed to the colleague test; "not as memos to an agent" dropped. `8317696` | Global floor; project may override |
| Constraint and consequence, no derivation | World | keep | Global floor; project may override |
| One argument stored once | World | keep | Global |
| Code carries no history | Patch | one example and the rationale dropped. `2b4edab` | Global floor; project may override |
| Exception: a trap that gets deleted unless written | World | keep | Global floor; project may override |
| No verification narrative | Patch | one example and the rationale dropped. `2b4edab` | Global floor; project may override |
| No gate watches this; same test for `SKILL.md` | World | keep | Global |

### Workflow
| Rule | Class | Status | Layer |
|---|---|---|---|
| Three stages naming pstack and mattpocock skills | Binding | keep. See note below | Global |
| Each stage hands over the next command | Binding | keep | Global |
| Offer `/clear` once state is on disk | Binding/World | keep | Global |
| One spec document, no derived copies | World | keep | Global principle; project supplies the document's path |
| Suggest `correct` on a repeated mistake; team-repo checks stay local | Binding/World | keep | Global |

### Git
| Rule | Class | Status | Layer |
|---|---|---|---|
| Commit or push only when asked | World | keep | Global |
| New branch before changing the default branch | World | keep | Global |
| English commit messages stating why | World | keep | Global default; a team repo may override |
| Conventional Commits (type list filled in from `git_gate.py`) | World | keep | Global default; a team repo may override |
| `BREAKING CHANGE:` in the body, never `!` | World | keep | Global default; a team repo may override |
| Dead code cleared in a separate commit before a refactor | World | keep | Global |
| Commits are checkpoints; tidy after review, tree-preserving | World | keep | Global |

### Outside `global-rules.md`
| File | Class | Status | Layer |
|---|---|---|---|
| `harness/rules/ui-layout.md` | Patch/World | added 2026-12-22. See note below | Global, loaded only for UI files |
| `~/.claude/rules/pstack-models.md` | Binding | machine-local; model names age with each model generation, revisit on every switch | Machine |

## Trial edits (settled)

1. Honest reporting slim version: `d2c7dee`.
2. Comments: "written for humans" slimmed, `8317696`. "No history" and "no verification narrative" reworded shorter, `2b4edab`.
3. Communication: the two English rules reworded shorter, `2b4edab`. Removing them outright is a candidate for the eval once it resumes, since they decide the language of observable output.
4. Workflow: dropped then; the details of the requirements stage moved on 2026-12-29. See note below.

## Why Workflow stays

**Revised 2026-12-29, by the user's choice**: the steps of the requirements stage moved to the `requirements` skill, since they load in every session and are needed only when a feature is designed. The routing (two stages, when to load the skill, the `converge` command) stays, for the first reason below. For the second, `install.sh` now also checks the names in that skill.

Tried in fresh `claude -p` sessions on a toy project, one run each and no comparison with the old text: three vague feature requests loaded the skill, a typo fix and a question did not, and one of the three was played through to the spec and the `converge` command. A request ending in "just do it" skipped the skill and went straight to code. If vague requests start to skip it too, move the steps back.

The move was proposed on the premise that Binding rows go stale with plugin releases and belong in the owning plugin. Two facts undo it:

- The routing must be in context in every session: the model hands the next command to the user even when no skill was invoked. A skill or plugin doc loads only on invocation, so moving the rows changes behaviour. `CLAUDE.md` also names this section as where the routing lives.
- Staleness is already guarded in structure: `bootstrap/install.sh` greps the skill names out of `global-rules.md` and warns about any that no installed plugin provides. Moving the rows would take them out of that check.

No single plugin owns the routing either: it spans pstack and mattpocock-skills and is this marketplace's own choice.


## Why UI layout is a path-scoped rule

Agents tend to place UI elements with fixed coordinates, which are hard to read and maintain. Decided with the user on 2026-12-22:

- **An order of preference with Bad / Good pairs, not a list of permitted uses**: the model should generalise, not be fenced in. `absolute` is not bad in itself; a fixed number standing in for a relationship is.
- **Scope**: positions, and margins or offsets used to push elements into place. Ordinary fixed sizes are left alone. Existing code is not refactored unasked.
- **Examples cover Flutter, SwiftUI and CSS**; other stacks are left to the model.
- **Not in `global-rules.md`**: it would load in every session, including projects without UI. **Not a skill**: the model has to think of loading it, and the habit shows up exactly when it does not.
- **Delivery**: plugins cannot ship rules, so `bootstrap/install.sh` links it into `~/.claude/rules/`; each machine reruns the script once.
- **Known limit**: the rule loads after the first read or write of a matching file, so a brand-new file's first write can miss it. `.dart` and `.swift` files without UI load it too. `.kt` is left out: most Kotlin files hold no UI.
- **ProtoPick's generated prototypes are out of scope.**

## What the Layer column shows

Almost every rule is Global. Only "Flutter and iOS are primary stacks" belongs to a project. The rest that touch projects are Global defaults a project may override (comment rules, commit conventions in a team repo) or Global principles a project fills in (the spec's path).

So the project layer cannot be filled by moving rules out of `global-rules.md`. Its content comes from each repo: build and test commands, verification, architecture boundaries, overrides of the Global defaults, pitfalls that actually happened. That makes the repo, not this file, the input of a project-harness deploy tool, which is still unplanned.
