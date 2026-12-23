# Repeated-mistake fixes: interrogate findings

`/pstack:interrogate`, 2026-12-23, on the four commits after `5b18dc8`, before the fixes were squashed into them. Two adversaries (opus medium, session model); the fable seat was not used because `agent_model_gate` refuses it. The main session reran every finding below. All five were fixed the same day; the fixes have had no outside review.

| # | Commit | Problem | New? | Found by |
|---|---|---|---|---|
| 1 | `b967b64` | A top-level symlink to a directory makes `git check-ignore` exit 128 after printing earlier matches. `git()` turns that into None, so `layout` lists every ignored directory. The old code kept the partial output, so it was right only when the ignored name sorted before the symlink. | Regression | both |
| 2 | `c564f0a` | With `PYTHONSAFEPATH=1`, `session_context.py` cannot import `git_gate`, and no global rules are injected. | Regression | both |
| 3 | `check.py` | CLAUDE.md says subprocess output is read as bytes, but `bootstrap/install.sh:322` uses `text=True` and `check.py` scans only `harness/**/*.py`. A non-UTF-8 error from `claude mcp add-json` gives a traceback instead of the `加入失敗` line; section 6 still runs. | False row is new, crash is old | both |
| 4 | `b967b64` | An ignored directory whose name is stored decomposed (`cafe` + U+0301) stays in `layout`, though the commit claims non-ASCII names are handled. | Old, claim is new | 2 |
| 5 | `check.py` | `check.py` misses forms its rules cover, listed below. | New | both |

## Fixes

1. `layout` sends names without a trailing slash, so a symlink no longer aborts the query.
2. `session_context.py` puts its own folder on `sys.path` before the import.
3. `install.sh` decodes the error with `errors='replace'`, `check.py` also scans `bootstrap/*.sh`, and the table row names its scope.
4. `layout` also asks git about the composed form of each name.
5. `check.py` covers every form listed below and accepts `mailto:` links. Still missed on purpose: root files such as `GLOSSARY.md` named under `harness/`, since most capitalised names there mean the target repo's file; reference-style links; and an `encoding=` on a different line from `subprocess.`.

## Repros

Each failed before its fix and passes after it.


1. Repo with `build/`, `src/`, `.gitignore` = `build/`, `ln -s src link`; `project_harness.py extract` prints `build, link, src`, required `link, src`.
2. `PYTHONSAFEPATH=1 uv run --script harness/hooks/session_context.py` prints `ModuleNotFoundError: No module named 'git_gate'`.
3. `install.sh` with a temp HOME and a stub `claude` whose `mcp add-json` writes `\377` to stderr and exits 1.
4. `git status --short --ignored` lists the directory as ignored; `extract` lists it in `layout`.
5. Each of these passes `check.py`:
   - under `harness/`: `../../../docs/design/x.md`, `./docs/design/x.md`, `.claude-plugin/marketplace.json`, and any path in a `.sh` file
   - in a guide: `./docs/gone.md`
   - deleting `docs/design/rules-ab-eval.md`, which the README table names without its directory
   - `encoding="utf-8"` or `text = True` in a subprocess call

   One false positive: a `mailto:` link in a guide is reported as a missing file.

## Held

- `install.sh`: a failed backup leaves the user's file untouched and sections 4 to 6 run; a normal run and a dry run behave as before (stub `claude`; real add and upgrade paths not exercised).
- Injected rules differ only by the dropped "change both" note. Gate verdicts are unchanged.
- `layout` drops ignored names with spaces and with composed non-ASCII characters when there is no symlink.
- `check.py` is clean on the current tree and fails on the past revisions.
- Not tested: paths that are not valid UTF-8.
