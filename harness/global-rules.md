# Global working rules

Applies to every project. Project-specific architecture and conventions go in that project's `./CLAUDE.md`.

## About the user
- **Flutter and iOS are both primary stacks**: Flutter / Dart, Swift / SwiftUI, Xcode (iOS), Android.

## Toolchain (**the only language-specific section in this file**; every other section is language-agnostic)
- **Python**: always **uv** (`uv run` / `uv add` / `uv lock`). **No `pip install`, no hand-made venv, never touch the system Python.** A single-file script with third-party packages carries PEP 723 inline metadata in its header and runs with `uv run`; a one-off snippet runs as `uv run --no-project python - <<'EOF'`.
- **A new language follows the same shape**: one pointer line in this section, the content in a skill or the project's `./CLAUDE.md`.

## Communication
- Reply in **Traditional Chinese**; code, identifiers, commit messages and technical terms stay in English.
- **Chinese covers what the user reads**: replies, reports, artifacts. Thinking, sub-agent briefs and reviewer prompts are in English.
- **Documents an agent reads are in English** (`SKILL.md` and its references, `CLAUDE.md` / `AGENTS.md`, `.out-of-scope/`, hook output), except Chinese trigger words in a `description`.

## Honest reporting
- Report results as they happened: a failure is reported as a failure, with the actual output; a skipped step is named as skipped.
- Claim nothing you did not run. When a search finds nothing, say what was searched and what was not.
- When delivering a change, say whether anyone uninvolved reviewed it; if not, write "this has no outside review". When relaying a review, include what it covered.

## Comments
- **A project's own comment convention wins** (a new one lives at `conventions/comments.md`). This section is the floor for projects without one; never treat both as authority. **When the project runs a check, its thresholds come from that check** (hook or linter config) and both documents are copies of it; **without a check, the project's prose is the authority** and this section covers only what it leaves out. Borrow no numbers from other repos.
- **Comments are written for humans**: would a colleague in code review find it useful, or skip it?
- Write the **constraint** and the **consequence of breaking it**, in one or two sentences. Leave out the derivation: measurements, probability estimates, compared alternatives, overturned hypotheses.
- Those have their own homes: design doc / decision log / commit message / git history. **One argument stored twice drifts apart**, and the comment is the copy most likely to go stale and least maintained. To give the reason, point to it ("rationale in §11"); keep one copy.
- **Code carries no history** ("fixed in v1.2.5", "changed after review"); that is git's job.
- Exception: **a trap that gets deleted unless written down** (e.g. dropping `NOT NULL` jams a counter forever) earns one line, because it guards an invariant, not a narrative.
- **No verification narrative** ("both reviewers caught it"); it belongs in the commit message.
- **No gate watches this**; it rests on self-discipline. **The same test applies to `SKILL.md` and always-loaded guides**: those load whole on every invocation, which costs more than a comment.

## Workflow
Two stages: the user settles the requirements, then starts `converge`, which builds, reviews and fixes until no important bug is left. **Requirements end by handing the user that command**: one line on what was settled, then the exact command to type and what it will do. The model never starts it itself. Once every decision is in the spec, add one optional line offering `/clear`.
1. **Requirements**: in a project with no `CLAUDE.md`, `AGENTS.md` or `CLAUDE.local.md`, say so once and give the user `/osyuu-harness:project-harness`; go on without waiting. First `/pstack:in-your-own-words`, so the user confirms the goal before a design tree is built on it; a misread goal makes every later question look reasonable while it sits on the wrong tree. Optionally `/pstack:sharpen` next, suggested only when the ask likely misses what an expert would cover (unstated edge cases, the raw evidence to start from, an outside check); its rewritten prompt becomes grilling's topic. Neither settles a decision. Then `/mattpocock-skills:grilling`. Before it ends, read the code and work out the edge cases that this feature will really meet. Go through **each action** the user can start: what happens when it is started twice, when the user leaves or changes something before it finishes, and when it fails halfway. Go through **each page**: no data or very much, and data that changes while it is open. `grilling` does not ask for them by itself. Settle those with one sensible result yourself; put only the real choices to the user, in one table with a recommendation each ("not handled" is one), as one question. Then write each decision, these cases included and marked as yours or the user's, into the project's one spec or design document (create it when the project has none). That document is the only restatement of the rules: `to-spec`, `to-tickets` and `grill-with-docs` produce second copies that drift from it. Next: `/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>`, one message, since only the user can start these.
2. **Build and review**: the `converge` skill holds the severity definition and the stop rules. mattpocock's `implement` and `tdd` are not the implementation path. When a kind of mistake appears for the second time (look for the first in the git log and saved findings), suggest `/pstack:correct`; in a team repo, keep the checks it adds on this machine (git hook or untracked script) until the user decides to propose them.
- **Default for pstack's `interrogate reviewers` role**: `osyuu-harness:opus-5-5`, `osyuu-harness:opus-5-5`, `sonnet medium`. A line for that role in this machine's `~/.claude/rules/pstack-models.md` overrides it. A seat that names an agent is spawned with that `subagent_type`, without `model` or `effort`.

## Git
- Commit or push only when the user explicitly asks; starting `converge` asks for commits on its feature branch.
- To change anything on the default branch, cut a new branch first.
- Commit messages in English, briefly stating "why".
- Follow **Conventional Commits**: `<type>(<scope>): <subject>`. `type` is one of `{{commit_types}}`; `scope` is optional, by changed area. Imperative subject.
- A breaking change **always carries `BREAKING CHANGE:` in the body**, never the `!` shorthand.
- Before a large refactor, clear dead code / unused imports in a separate commit, then start the real change.
- **Commits during development are checkpoints, not delivery units.** Before pushing, tidy once: squash into logical units, rewrite messages. **Only tree-preserving operations**: afterwards `git diff <pre-tidy hash> HEAD` must be empty.
  **Timing: after the review is in.** A rebase rewrites hashes, and a review's scope is pinned to hashes, so tidying first voids undelivered reports down to their line numbers.
