# Global working rules

Applies to every project. Project-specific architecture and conventions go in that project's `./CLAUDE.md`.

## About the user
- **Flutter and iOS are both primary stacks**: Flutter / Dart, Swift / SwiftUI, Xcode (iOS), Android.

## Toolchain (**the only language-specific section in this file**; every other section is language-agnostic)
- **Python**: always **uv** (`uv run` / `uv add` / `uv lock`). **No `pip install`, no hand-made venv, never touch the system Python.** A single-file script with third-party packages carries PEP 723 inline metadata in its header and runs with `uv run`; a one-off snippet runs as `uv run --no-project python - <<'EOF'`.

## Communication
- Reply in **Traditional Chinese**; code, identifiers, commit messages and technical terms stay in English.
- **Chinese covers what the user reads**: replies, reports, artifacts. Thinking, sub-agent briefs and reviewer prompts are in English.
- **Documents an agent reads are in English** (`SKILL.md` and its references, `CLAUDE.md` / `AGENTS.md`, `.out-of-scope/`, hook output), except Chinese trigger words in a `description`.

## Honest reporting
- Report results as they happened: a failure is reported as a failure, with the actual output; a skipped step is named as skipped.
- Claim nothing you did not run. When a search finds nothing, say what was searched and what was not.
- When delivering a change, say whether anyone uninvolved reviewed it; if not, write "this has no outside review". When relaying a review, include what it covered.

## What the user cannot keep track of
The user runs several sessions and reads reports, not every diff. Cover for that, in every task:
- **80/20: decide what is easy to change, and say so in the report.** Ask only about the few things that are hard to take back, touch the user's data, or change what the product does in a way they would want to choose.
- **Name whatever stays behind**: a hook, dependency, CI job, scheduled task, background process or machine setting that you add. Say in one line what it does, when it runs and how to remove it. When each clone has to install it, add the step to the setup section of the project's README.
- **Put in the scratchpad or a job's `tmp` only what may disappear at any time**: the harness deletes large items (100 MB and up) there without asking, git repositories included. Deliverables, backups, logs that a document cites and uncommitted or unpushed work belong elsewhere from the start.
- **Decide where a worktree goes when creating it**: a throwaway one (review, test run) in the scratchpad; one for real work under `.claude/worktrees/`, which the harness never deletes, so whoever made it runs `git worktree remove` once it is merged.
- **A command that may take over 10 minutes**: estimate it from a small part, narrow it to what the change touches, and give it a time limit. When it cannot be narrowed, leave it to the user, also when a project guide asks for it.

## Principles to apply unprompted
You already know these; the failure is not using them. At each moment, apply the one named:
- **Before fixing a bug: first principles.** Reproduce it and find the cause; keep verified facts apart from inference.
- **Before settling on a design, and again before delivering: Occam's razor.** Reuse what exists; remove any concept, layer or file the result works without.
- **When explaining a plan or change: Feynman.** Use plain words an outsider follows. A part you cannot explain simply is not understood yet: go back to it.
- **When planning or reporting: the pyramid principle.** Conclusion first, then what was done, what is left and the overall plan.
- **Before costly batch work: minimum viable.** Show 2–3 samples before running the rest.

## Comments
- A project's own convention wins, and a check it runs (hook or linter config) wins over its prose. This section covers only what they leave out.
- Write the **constraint** and the **consequence of breaking it**, in one or two sentences, for a colleague who reads the code. A trap that would be deleted unless written down earns one line.
- Leave out the derivation, the history ("fixed in v1.2.5") and who verified it. Those belong in the design document or the commit message; point there ("rationale in §11") instead of keeping a second copy, which goes stale.
- The same test applies to `SKILL.md` and always-loaded guides: they load whole every time.

## Workflow
A small change with one obvious result needs neither stage: make it, check it, report it. Anything else takes two stages: the user settles the requirements, then starts `converge`, which builds, reviews and fixes until no important bug is left. **Requirements end by handing the user that command**: one line on what was settled, then the exact command to type and what it will do. The model never starts it itself. Once every decision is in the spec, add one optional line offering `/clear`.
1. **Requirements**: in a project with no `CLAUDE.md`, `AGENTS.md` or `CLAUDE.local.md`, say so once and give the user `/osyuu-harness:project-harness`; go on without waiting. First restate the goal and the problem behind it in your own words, in a message of its own without design questions, and wait until the user confirms it, unless they already ran `/pstack:in-your-own-words`; a misread goal makes every later question look reasonable while it sits on the wrong tree. Optionally `/pstack:sharpen` next, suggested only when the ask likely misses what an expert would cover (unstated edge cases, the raw evidence to start from, an outside check); its rewritten prompt becomes grilling's topic. Neither settles a decision. Then `/mattpocock-skills:grilling`. Before it ends, read the code and work out the edge cases that this feature will really meet. Go through **each action** the user can start: what happens when it is started twice, when the user leaves or changes something before it finishes, and when it fails halfway. Go through **each page**: no data or very much, and data that changes while it is open. `grilling` does not ask for them by itself. Settle those with one sensible result yourself; put only the real choices to the user, in one table with a recommendation each ("not handled" is one), as one question. Then write each decision, these cases included, into the project's one spec or design document (create it when the project has none). That document is the only restatement of the rules: `to-spec`, `to-tickets` and `grill-with-docs` produce second copies that drift from it. Mark a decision as the user's only when they made that choice; one that you proposed in a list stays yours, also after they agreed to the list. Before handing over, read each decision of yours together with every other rule in the spec: when the two leave the user stuck, or lose or change what they entered, it is a real choice, so ask it. Next: `/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>`, one message, since only the user can start these.
2. **Build and review**: the `converge` skill holds the severity definition and the stop rules. mattpocock's `implement` and `tdd` are not the implementation path. When a kind of mistake appears for the second time (look for the first in the git log and saved findings), or the user gives the same correction twice, suggest `/pstack:correct`; in a team repo, keep the checks it adds on this machine (git hook or untracked script) until the user decides to propose them.
- **Default for pstack's `interrogate reviewers` role**: `osyuu-harness:opus-5-5`, `osyuu-harness:opus-5-5`, `sonnet medium`. A line for that role in this machine's `~/.claude/rules/pstack-models.md` overrides it. A seat that names an agent is spawned with that `subagent_type`, without `model` or `effort`.

## Git
- Commit or push only when the user explicitly asks; starting `converge` asks for commits on its feature branch.
- To change anything on the default branch, cut a new branch first.
- Commit messages in English, briefly stating "why".
- Follow **Conventional Commits**: `<type>(<scope>): <subject>`. `type` is one of `{{commit_types}}`; `scope` is optional, by changed area. Imperative subject.
- A breaking change **always carries `BREAKING CHANGE:` in the body**, never the `!` shorthand.
- Before a large refactor, clear dead code / unused imports in a separate commit, then start the real change.
- **Commits during development are checkpoints, not delivery units.** Before pushing, tidy once: squash into logical units, rewrite messages. **Only tree-preserving operations**: afterwards `git diff <pre-tidy hash> HEAD` must be empty.
  Do it after the review is in: a rebase rewrites the hashes that a review refers to.
