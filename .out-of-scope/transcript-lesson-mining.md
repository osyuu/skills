# Extracting lessons or memories from session transcripts

A background step would read finished session transcripts, extract candidate lessons, and either write them directly (Codex's agent-maintained memory) or queue them in an inbox for the user to review (Gemini CLI). Both forms are rejected; `/project-harness lesson` stays manually triggered.

## Why this is out of scope

- **The automatic half already exists.** Claude Code's auto memory has the model save notes during the session. A second extractor would duplicate it without adding the one thing lessons need: evidence.
- **Lessons need evidence, and the manual trigger is cheap.** A lesson cites a commit, an error or command output from the session that produced it; the person who just hit the pitfall is the one who knows it matters. Typing `/project-harness lesson` costs less than reviewing an inbox of guesses.
- **Every session pays.** Extraction needs an LLM pass over the transcript, for example `claude -p` from a SessionEnd hook, on every session, including the ones with nothing to learn.

## Conditions to reconsider

The same pitfall hits the same repo twice, and the first time was never recorded as a lesson.

## Prior requests

- Rejected while designing `project-harness` (`docs/design/project-harness.md`): the user chose manual triggering.
- Re-examined in its inbox form in the arXiv 2609.00006 pattern review (`docs/design/paper-2609-patterns.md`), item 5.
