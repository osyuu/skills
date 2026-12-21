# Test suites for the harness

## Why this is out of scope

- **Over-specified tests narrowed the model's reasoning.** An earlier round wrote many tight tests; they pinned behaviour so closely that the model worked to satisfy them instead of reasoning about the change, and they were removed.
- **Testing is the workflow's job.** Development here runs on pstack's `poteto-mode`, whose playbooks already cover writing tests when a change needs them; a standing suite in this repo would be a second, competing source.

## Conditions to reconsider

A harness regression reaches a machine that the implementation workflow's own tests on that change would not have caught.

## Prior requests

- Proposed again during a review of whether the repo meets its goals: an empty `harness/tests/run.sh` left after the removal exited 0 and was mistaken for a passing suite. It was deleted so the absence is visible.
- Proposed again on 2026-12-21, for the `check_imports.py` that verified project-harness decisions 9 and 16: declined, since the condition to reconsider has not occurred. The script stays outside the repo.
