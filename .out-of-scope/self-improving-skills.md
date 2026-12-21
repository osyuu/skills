# Skills that the agent writes and revises on its own

An agent would create or patch skills from completed tasks and curate the collection (Hermes's self-improving skill loop; Gemini CLI's skill-extraction inbox in part).

## Why this is out of scope

- **It grows methodology no one chose.** This marketplace holds only what its upstreams lack or what must be adapted per project; their methodology is never copied here. Agent-generated skills would be a local methodology that bypasses that choice.
- **It ships unreviewed code to every machine.** Skills in this repo reach every machine through the marketplace's `autoUpdate`. A skill the agent wrote and no one reviewed would travel the same path, the supply-chain risk the paper's §12.5 describes.
- **A human-driven path already exists.** The official `skill-creator` plugin writes and evaluates a skill when the user invokes it, with the user watching.

## Conditions to reconsider

None.

## Prior requests

- Raised from the arXiv 2609.00006 pattern review (`docs/design/paper-2609-patterns.md`), item 6, to record a rejection that until then was only implied.
