# skills

Osyuu's personal Claude Code marketplace. It holds only what its upstreams lack: requirements interviews come from `mattpocock-skills` (`grilling`), implementation from `pstack` (`poteto-mode`); their methodology is never copied here. The routing lives in `harness/global-rules.md` § Workflow. Rejected paths live in `.out-of-scope/`.

## New machine

Clone and run `sh bootstrap/install.sh`; details in `bootstrap/README.md`.
**The user's global rules live in `harness/global-rules.md`**, injected at session start by `session_context`; machines get them through the `osyuu` marketplace's `autoUpdate`, or at once by rerunning `bootstrap/install.sh`; only what is pushed reaches them. `~/.claude/CLAUDE.md` stays machine-local. Past the hook's 10,000-character cap the rules are cut short.

## Hooks

Terms are defined in `GLOSSARY.md`. **A hook is a gate, never a judge**: before adding or changing a hook, read `.out-of-scope/judge-hooks.md`.

## Environment facts (findable, but expensive)

- **Changes apply only to new sessions**: a skill's full text is pulled into the conversation when invoked and never refreshed.
- **Third-party marketplaces update on their own only with `autoUpdate` on**, which `bootstrap/install.sh` sets: up to ten minutes after the first message of an interactive session. Updates track git HEAD, not `metadata.version`.
- **`claude plugin marketplace add` on an already-registered marketplace rewrites its settings entry and drops `autoUpdate`**; `install.sh` skips registered ones for that reason.
- **`harness/.claude-plugin/plugin.json` declares no `version`** on purpose: with one declared, the install cache is keyed by it (`cache/osyuu/osyuu-harness/<version>/`), and whether an unbumped version still updates is unverified. Without it, updates track the commit.
