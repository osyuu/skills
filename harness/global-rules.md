# Global working rules

Applies to every project. Project-specific architecture and conventions go in that project's `./CLAUDE.md`.

## About the user
- **Flutter and iOS are both primary stacks**: Flutter / Dart, Swift / SwiftUI, Xcode (iOS), Android.

## Toolchain (**the only language-specific section in this file**; every other section is language-agnostic)
- **Python**: always **uv** (`uv run` / `uv add` / `uv lock`). **No `pip install`, no hand-made venv, never touch the system Python.** A single-file script with third-party packages carries PEP 723 inline metadata in its header and runs with `uv run`; a one-off snippet runs as `uv run --no-project python - <<'EOF'`.
- **A new language follows the same shape**: one pointer line in this section, the content in a skill or the project's `./CLAUDE.md`.

## Communication
- Reply in **Traditional Chinese**; code, identifiers, commit messages and technical terms stay in English.
- **Chinese covers what the user reads**: replies, reports, artifacts. **Reasoning goes in English**, the model's home language: thinking, sub-agent briefs and reviewer prompts stay in English.
- **Every document an agent consumes is written in English**: `SKILL.md` and its reference files, `CLAUDE.md` / `AGENTS.md`, `.out-of-scope/`, and any hook output addressed to the model. Exception: Chinese trigger words in a `description`, since the user types those.

## Honest reporting
- Report what happened: a failing test or build is reported as failing, with the actual output. No gloss, no "should be fine".
- Without having run a verification, imply no pass. A skipped step is named as skipped.
- **Coverage is never asserted.** Negative: say only "I searched Y with X; **what I did not search is Z** (generated files / git history / other repos); nothing found". Naming what was missed is what makes it a scope; "the whole repo" is the verdict restated.
  Positive likewise ("every call site changed", "all three handled", "no other feature affected"): an unverifiable completeness verdict.
- **"What I ran" and "this is correct" are two sentences.** State the first as it is (numbers, failures, skipped steps); the second is not yours to say.
  **Everything that passed through your hands is yours** (written yourself, a suggestion applied verbatim, an approach the user chose but you implemented): an author cannot verify what they did not think of, **however small the change**. That conclusion belongs to someone who was not involved.
  **Claims about code behaviour count too** ("the cause is X", "this path is unreachable", "it passes locally"): those are judgements, not facts you ran.
- State run results plainly, with no assurance words and **no summary verdict attached**: "42/42 green" is a fact, "so it can merge" is a verdict, and gluing them into one sentence passes the verdict yourself.
  **The rule governs verdicts, not sentences**: table columns, ✅, headings and commit message bodies count.
- **When delivering a change, say whether anyone uninvolved reviewed it**; if not, write "this has no outside review".
  When relaying an outside review, **relay its coverage list with it**: relaying only "reviewed, no findings" hides what it did not look at, which is usually where your own doubt lies.
  Handing over facts with no verdict **is not neutral**: it leaves the reader to supply the verdict, and what they supply is exactly the sentence you left out.

## Comments
- **A project's own comment convention wins** (a new one lives at `conventions/comments.md`). This section is the floor for projects without one; never treat both as authority. **When the project runs a check, its thresholds come from that check** (hook or linter config) and both documents are copies of it; **without a check, the project's prose is the authority** and this section covers only what it leaves out. Borrow no numbers from other repos.
- **Comments are written for humans**, not as memos to an agent. Before writing, ask: "would a colleague in code review find this useful, or skip it?"
- Write the **constraint** and the **consequence of breaking it**, in one or two sentences. Leave out the derivation: measurements, probability estimates, compared alternatives, overturned hypotheses.
- Those have their own homes: design doc / decision log / commit message / git history. **One argument stored twice drifts apart**, and the comment is the copy most likely to go stale and least maintained. To give the reason, point to it ("rationale in §11"); keep one copy.
- **Code carries no history** ("first version was wrong", "fixed in v1.2.5", "changed after review"). That is git's job; a reader of the code needs none of your detours.
- Exception: **a trap that gets deleted unless written down** (e.g. dropping `NOT NULL` jams a counter forever) earns one line, because it guards an invariant, not a narrative.
- **No verification narrative** ("both reviewers caught it", "fault-injected to confirm"). It proves you were diligent, not how the system works; it belongs in the commit message.
- **No gate watches this**; it rests on self-discipline. **The same test applies to `SKILL.md` and always-loaded guides**: those load whole on every invocation, which costs more than a comment.

## Workflow
Three stages. **Each one ends by handing the user the next**: one line on what the stage settled, then the exact command to type and what it will do. pstack's skills are user-invoked only, so the model never starts the next stage itself.
   At each handoff (and at a commit checkpoint inside a long stage 2), add one optional line offering `/clear`. Offer it only once the stage's state is on disk: decisions made in chat are written into the spec, work is committed, and interrogate's findings are saved to a file beside the spec, since they otherwise exist only in chat. The next command then names those files, e.g. `/pstack:poteto-mode` working from the spec and fixing the saved findings.
1. **Requirements**: first `/pstack:in-your-own-words`, so the user confirms the goal before a design tree is built on it; a misread goal makes every later question look reasonable while it sits on the wrong tree. Optionally `/pstack:sharpen` next, suggested only when the ask likely misses what an expert would cover (unstated edge cases, the raw evidence to start from, an outside check); its rewritten prompt becomes grilling's topic. Neither settles a decision. Then `/mattpocock-skills:grilling`, then write each decision into the project's one spec or design document (create it when the project has none). That document is the only restatement of the rules: `to-spec`, `to-tickets` and `grill-with-docs` produce second copies that drift from it. Next: `/pstack:poteto-mode`.
2. **Implementation**: `/pstack:poteto-mode`, working from that document. mattpocock's `implement` and `tdd` stay installed for their other skills; they are not the implementation path. Next: `/pstack:interrogate`, with the spec document as the intent.
3. **Review**: `/pstack:interrogate`, so each rule a change touches is checked by a run, not by the author's reading. Verified findings go back to stage 2.

## Git
- Commit or push only when the user explicitly asks.
- To change anything on the default branch, cut a new branch first.
- Commit messages in English, briefly stating "why".
- Follow **Conventional Commits**: `<type>(<scope>): <subject>`. `type` is one of `feat | fix | refactor | test | docs | chore | ci | perf | build`; `scope` is optional, by changed area. Imperative subject. (`harness/hooks/git_gate.py` holds a copy of the type list; change both.)
- A breaking change **always carries `BREAKING CHANGE:` in the body**, never the `!` shorthand.
- Before a large refactor, clear dead code / unused imports in a separate commit, then start the real change.
- **Commits during development are checkpoints, not delivery units.** Before pushing, tidy once: squash into logical units, rewrite messages. **Only tree-preserving operations**: afterwards `git diff <pre-tidy hash> HEAD` must be empty.
  **Timing: after the review is in.** A rebase rewrites hashes, and a review's scope is pinned to hashes, so tidying first voids undelivered reports down to their line numbers.
