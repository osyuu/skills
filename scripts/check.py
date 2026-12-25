# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Repo lint for mistakes agents repeated here. Reads files only; it runs no harness code and is not a hook.

  uv run --script scripts/check.py [repo root]

Each rule is listed in CLAUDE.md § Enforced rules.
"""

import json
import re
import sys
from pathlib import Path

GUIDES = ("README.md", "README.ja.md", "README.zh-TW.md", "CLAUDE.md", "GLOSSARY.md", "bootstrap/README.md")
DIRS = ("docs", "bootstrap", "harness", "scripts", ".claude-plugin", ".out-of-scope")
REPO_PATH = rf"(?<![\w/.~}}-])((?:\.\.?/)*(?:{'|'.join(map(re.escape, DIRS))})/[\w./-]*\w)"
LINK = r"\]\((?![a-z]+:|#)([^)#\s]+)"
# A file named without its directory, as README's tables do. Capitalised names are other repos' files.
BARE_NAME = r"`([a-z][\w-]*\.(?:md|py|sh))`"


def lines(path: Path):
    return enumerate(path.read_text(encoding="utf-8").splitlines(), 1)


def shipped_pointers(root: Path):
    """The plugin ships only harness/, so on other machines a path from the repo root leads nowhere."""
    for path in sorted((root / "harness").rglob("*")):
        # Claude Code writes tsconfig.json for the editor; it is gitignored and never ships.
        if path.suffix not in (".md", ".py", ".sh", ".json") or path.name == "tsconfig.json":
            continue
        for n, line in lines(path):
            for ref in re.findall(REPO_PATH, line):
                yield path, n, f"`{ref}` is not shipped with the plugin. State the content here, or use ${{CLAUDE_PLUGIN_ROOT}}/<path inside harness/>."


def guide_pointers(root: Path):
    names = {p.name for d in DIRS for p in (root / d).rglob("*")}
    for path in (root / g for g in GUIDES):
        if not path.is_file():
            continue
        for n, line in lines(path):
            dead = {ref for ref in re.findall(LINK, line) if not (path.parent / ref).exists()}
            dead |= {ref for ref in re.findall(REPO_PATH, line) if not ((root / ref).exists() or (path.parent / ref).exists())}
            dead |= set(re.findall(BARE_NAME, line)) - names
            for ref in sorted(dead):
                yield path, n, f"`{ref}` does not exist. Point to its replacement or delete the mention."


def one_description(root: Path):
    path = root / ".claude-plugin" / "marketplace.json"
    for plugin in json.loads(path.read_text(encoding="utf-8"))["plugins"]:
        source = plugin["source"]
        if isinstance(source, str) and "description" in plugin:
            yield path, 1, f"drop `description` from {plugin['name']}: Claude Code reads it from {source}/.claude-plugin/plugin.json."


def subprocess_text(root: Path):
    for path in sorted([*(root / "harness").rglob("*.py"), *(root / "bootstrap").glob("*.sh")]):
        for n, line in lines(path):
            if re.search(r"\b(?:text|universal_newlines)\s*=\s*True|\bsubprocess\..*\bencoding\s*=", line):
                yield path, n, "decoding inside subprocess crashes on output that is not UTF-8. Read bytes, then decode with an error handler."


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent).resolve()
    found = [
        f"{path.relative_to(root)}:{n}: {message}"
        for rule in (shipped_pointers, guide_pointers, one_description, subprocess_text)
        for path, n, message in rule(root)
    ]
    print("\n".join(found) or "check: no problems")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
