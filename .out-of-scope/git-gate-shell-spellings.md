# Catching every shell spelling of a force push in git_gate

`git_gate` reads the command as text. It catches git's own option and refspec syntax: clustered short flags, abbreviated long options, quoted refspecs. It does not catch what the shell or git config rewrites before git runs: an absolute git path, global options given with a space-separated value (`--git-dir .git`), backslash escapes (`\+main`), brace or variable expansion, aliases, and forcing set in config (`-c remote.origin.mirror=true`, a `+` refspec in `remote.<name>.push`). Arguments also end at `;`, `&`, `|` or a newline even inside quotes, so a force flag placed after a value like `-o 'ci;skip'` passes.

## Why this is out of scope

- **Regex is not a shell.** Each of these needs a shell expansion step or a read of git config, and each regex patch widens the match until everyday commands start asking; the cost lands on every plain push.
- **The threat is a mistake, not an adversary.** The gate stops an agent from force-pushing by accident. An agent that writes `$S` or an alias to reach a force push is not making that accident.

## Conditions to reconsider

An agent on one of these machines actually force-pushes or deletes a remote ref through one of these spellings.

## Prior requests

- An outside review of the push-bypass fix listed these as gaps. Clustered flags, quoted refspecs, `--prune`, abbreviated long options and the `-p`/`-P` global options were fixed; the rest were left here.
