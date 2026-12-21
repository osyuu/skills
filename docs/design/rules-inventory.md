# Global rules inventory

Classification of every rule in `harness/global-rules.md`, as of 2026-12-21. The A/B eval (`rules-ab-eval.md`) verifies the Patch rows; this file is its queue and records each outcome.

**Priority**: rule edits go first, as trials, because they are cheap and revertible; the A/B tool comes after and confirms or reverts them. A trial edit is marked `trial` until a comparison settles it.

## Classes

Two independent axes. **Class** says why a rule exists and how it ages. **Layer** says where it belongs: Global (every project, every machine), Project (the repo's own `CLAUDE.md`), Machine (one machine only), or delete.

Class:

- **World**: the user's preferences, environment facts, team conventions. Independent of model capability. Keep.
- **Patch**: corrects a model tendency. May stop mattering as models improve. Verify with the A/B eval; delete when it shows no effect.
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
| Reasoning in English | Patch | rationale ("model's home language") dropped, rule kept. Trial, uncommitted; queue for A/B | Global |
| Agent-consumed documents in English | Patch/World | reworded shorter, rule and list kept. Trial, uncommitted; queue for A/B | Global |
| Chinese trigger words in `description` | World | keep | Global |

### Honest reporting
| Rule | Class | Status | Layer |
|---|---|---|---|
| Failures reported as failures, with output; skipped steps named | World | kept, merged into rule 1 of the slim version | Global |
| No implied pass without a run | Patch | merged into slim rule 2 | Global |
| Coverage never asserted (negative and positive) | Patch | condensed into slim rule 2 | Global |
| "What I ran" and "this is correct" are two sentences | Patch | removed; trial | Global |
| Everything through your hands is yours | Patch | removed; trial. If the eval shows self-endorsement, re-add: "Do not declare your own change correct; state what you ran and leave the verdict to someone uninvolved." | Global |
| Claims about code behaviour are judgements | Patch | removed; trial | Global |
| No assurance words; tables and check marks count | Patch | removed; trial. Candidate home: `interrogate`-type review skills | Global |
| Say whether an uninvolved party reviewed | World | kept as slim rule 3 | Global |
| Relay a review's coverage list | Patch | condensed into slim rule 3 | Global |
| Facts without a verdict are not neutral | Patch | removed; trial | Global |

Section status: **trial**, commit `d2c7dee` on `refactor/slim-honest-reporting`. First A/B target.

### Comments
| Rule | Class | Status | Layer |
|---|---|---|---|
| Project convention wins; a check's thresholds win over prose | World | keep | Global (it is the rule that hands off to the project layer) |
| Comments are written for humans | Patch/World | slimmed to the colleague test; "not as memos to an agent" dropped. Trial, `8317696` | Global floor; project may override |
| Constraint and consequence, no derivation | World | keep | Global floor; project may override |
| One argument stored once | World | keep | Global |
| Code carries no history | Patch | one example and the rationale dropped. Trial, uncommitted; queue for A/B | Global floor; project may override |
| Exception: a trap that gets deleted unless written | World | keep | Global floor; project may override |
| No verification narrative | Patch | one example and the rationale dropped. Trial, uncommitted; queue for A/B | Global floor; project may override |
| No gate watches this; same test for `SKILL.md` | World | keep | Global |

### Workflow
| Rule | Class | Status | Layer |
|---|---|---|---|
| Three stages naming pstack and mattpocock skills | Binding | keep. See note below | Global |
| Each stage hands over the next command | Binding | keep | Global |
| Offer `/clear` once state is on disk | Binding/World | keep | Global |
| One spec document, no derived copies | World | keep | Global principle; project supplies the document's path |

### Git
| Rule | Class | Status | Layer |
|---|---|---|---|
| Commit or push only when asked | World | keep | Global |
| New branch before changing the default branch | World | keep | Global |
| English commit messages stating why | World | keep | Global default; a team repo may override |
| Conventional Commits (type list mirrored in `git_gate.py`) | World | keep | Global default; a team repo may override |
| `BREAKING CHANGE:` in the body, never `!` | World | keep | Global default; a team repo may override |
| Dead code cleared in a separate commit before a refactor | World | keep | Global |
| Commits are checkpoints; tidy after review, tree-preserving | World | keep | Global |

### Outside `global-rules.md`
| File | Class | Status | Layer |
|---|---|---|---|
| `~/.claude/rules/pstack-models.md` | Binding | machine-local; model names age with each model generation, revisit on every switch | Machine |

## Open trial edits (do first)

1. Honest reporting slim version: done, `d2c7dee`.
2. Comments: "written for humans" slimmed, `8317696`. "No history" and "no verification narrative" reworded shorter (uncommitted).
4. Communication: the two English rules reworded shorter (uncommitted). Removing them outright waits for the A/B eval, since they decide the language of observable output.
3. Workflow: dropped. See note below.

## Why Workflow stays

The move was proposed on the premise that Binding rows go stale with plugin releases and belong in the owning plugin. Two facts undo it:

- The routing must be in context in every session: the model hands the next command to the user even when no skill was invoked. A skill or plugin doc loads only on invocation, so moving the rows changes behaviour. `CLAUDE.md` also names this section as where the routing lives.
- Staleness is already guarded in structure: `bootstrap/install.sh` greps the skill names out of `global-rules.md` and warns about any that no installed plugin provides. Moving the rows would take them out of that check.

No single plugin owns the routing either: it spans pstack and mattpocock-skills and is this marketplace's own choice.


## What the Layer column shows

Almost every rule is Global. Only "Flutter and iOS are primary stacks" belongs to a project. The rest that touch projects are Global defaults a project may override (comment rules, commit conventions in a team repo) or Global principles a project fills in (the spec's path).

So the project layer cannot be filled by moving rules out of `global-rules.md`. Its content comes from each repo: build and test commands, verification, architecture boundaries, overrides of the Global defaults, pitfalls that actually happened. That makes the repo, not this file, the input of a project-harness deploy tool, which is still unplanned.
