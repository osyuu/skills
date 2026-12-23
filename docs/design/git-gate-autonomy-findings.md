# git_gate without prompts: review findings

`/pstack:interrogate`, 2026-12-23, on the uncommitted change against `df89942`. Two adversaries, both Opus. Every finding was rerun by the main session. All seven were fixed the same day. No finding is in the hook's code.

| # | Where | Problem | Fix | Found by |
|---|---|---|---|---|
| 1 | `bootstrap/README.md:68` | The acceptance step expects `echo "git push --force"` to open a confirmation box. The gate now prints nothing, so a correct install looks broken. | Test with a bad commit subject and expect a `deny` | 1 |
| 2 | `docs/design/project-harness.md:121` | Requires the gate to return "every other verdict in the command (e.g. a force-push `ask`)" for a non-UTF-8 pattern. There is no other verdict now. | Drop that clause | 1, 2 |
| 3 | `git-gate-autonomy.md`, Evidence | The counts are wrong. The author's script let transcript copies without a timestamp overwrite dated ones. The adversaries counted 212, because they kept the first copy even when it had no timestamp. Keeping the first dated copy gives 220 would ask, 186 discards and 34 push matches, 2026-12-08 to 2026-12-22 UTC. 7 commands changed a remote, not 2: 5 branch deletions and 2 force pushes. | Replace the numbers | 2 |
| 4 | `git-gate-autonomy.md`, Evidence | "The only two refusals were headless probes" is false. The auto mode classifier also refused two commands on 2026-12-08 that began with `git checkout -- .`, in clones under `fl-eval/r/`. Both also ran `git stash drop`, which the default rule never exempts. "No user rejection" still holds. | State all four | 1, 2 |
| 5 | `git-gate-autonomy.md`, Goal; `git-gate-destructive-actions.md` | A hook's `ask` does not always wait for a human. The docs say it "normally" goes to the prompt; the classifier can deny some calls first, and `-p` with nobody to answer denies. | Say "normally", and limit the claim to interactive sessions | 1 |
| 6 | `git-gate-autonomy.md`, Accepted costs | Overstated. In terminal sessions the prompt after 3 blocks in a row can time out after two minutes, and Claude continues. The next prompt in that run of blocks waits. | Add the countdown | 1 |
| 7 | `README.md:52` | Lists the bypass-mode `ask` question as pending; this change marks it superseded. | Drop it from the pending items | 1, 2 |

"Files to change" in the spec also lacked `bootstrap/README.md` and `project-harness.md`; both were added.

## Held

- `deny` output was identical between the old and new gate over about 47,400 transcript Bash commands, and the new gate never returned `ask`.
- The six formerly asking commands print nothing. Bad, good, custom-pattern and broken-pattern commits behave as specified.
- Both 14-hour waits, the two auto mode rules and the 3/20 thresholds match the spec.
- Not rerun by the adversaries: the live auto mode probes.
