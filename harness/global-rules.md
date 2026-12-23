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
Three stages. **Each one ends by handing the user the next**: one line on what the stage settled, then the exact command to type and what it will do. pstack's skills are user-invoked only, so the model never starts the next stage itself.
   At each handoff (and at a commit checkpoint inside a long stage 2), add one optional line offering `/clear`. Offer it only once the stage's state is on disk: decisions made in chat are written into the spec, work is committed, and interrogate's findings are saved to a file beside the spec, since they otherwise exist only in chat. The next command then names those files, e.g. `/pstack:poteto-mode` working from the spec and fixing the saved findings.
1. **Requirements**: first `/pstack:in-your-own-words`, so the user confirms the goal before a design tree is built on it; a misread goal makes every later question look reasonable while it sits on the wrong tree. Optionally `/pstack:sharpen` next, suggested only when the ask likely misses what an expert would cover (unstated edge cases, the raw evidence to start from, an outside check); its rewritten prompt becomes grilling's topic. Neither settles a decision. Then `/mattpocock-skills:grilling`, then write each decision into the project's one spec or design document (create it when the project has none). That document is the only restatement of the rules: `to-spec`, `to-tickets` and `grill-with-docs` produce second copies that drift from it. Next: `/pstack:poteto-mode`.
2. **Implementation**: `/pstack:poteto-mode`, working from that document. mattpocock's `implement` and `tdd` stay installed for their other skills; they are not the implementation path. Next: `/pstack:interrogate`, with the spec document as the intent.
3. **Review**: `/pstack:interrogate`, so each rule a change touches is checked by a run, not by the author's reading. Verified findings go back to stage 2. When a kind of mistake appears for the second time (look for the first in the git log and saved findings), suggest `/pstack:correct`; in a team repo, keep the checks it adds on this machine (git hook or untracked script) until the user decides to propose them.

## Git
- Commit or push only when the user explicitly asks.
- To change anything on the default branch, cut a new branch first.
- Commit messages in English, briefly stating "why".
- Follow **Conventional Commits**: `<type>(<scope>): <subject>`. `type` is one of `{{commit_types}}`; `scope` is optional, by changed area. Imperative subject.
- A breaking change **always carries `BREAKING CHANGE:` in the body**, never the `!` shorthand.
- Before a large refactor, clear dead code / unused imports in a separate commit, then start the real change.
- **Commits during development are checkpoints, not delivery units.** Before pushing, tidy once: squash into logical units, rewrite messages. **Only tree-preserving operations**: afterwards `git diff <pre-tidy hash> HEAD` must be empty.
  **Timing: after the review is in.** A rebase rewrites hashes, and a review's scope is pinned to hashes, so tidying first voids undelivered reports down to their line numbers.
