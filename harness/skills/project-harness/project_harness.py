# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Deterministic half of the project-harness skill: read repo facts, splice approved drafts into CLAUDE.local.md.

  extract  print repo facts as JSON (read-only)
  check    compare the source hashes stored in CLAUDE.local.md with the current files
  apply    write one section of CLAUDE.local.md from a draft, and reconcile its imports fence, atomically

The default root is the cwd's work tree, whose CLAUDE.local.md is the one Claude Code loads there.
Never writes CLAUDE.md or .gitignore.
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

LOCAL = "CLAUDE.local.md"
SECTIONS = ("facts", "overrides", "lessons")
HEADINGS = {"facts": "Facts", "overrides": "Overrides", "lessons": "Lessons"}
SOURCES_RE = re.compile(r"^<!-- project-harness:sources (\{.*\}) -->$", re.M)
SKIP_DIRS = {"node_modules", "build", "Pods", "DerivedData", "Carthage", "vendor"}
SEARCH_DEPTH = 2
AGENTS = "AGENTS.md"
# How each team file imports AGENTS.md, relative to itself.
TEAM_FILES = {"CLAUDE.md": r"(?:\./)?AGENTS\.md", ".claude/CLAUDE.md": r"\.\./AGENTS\.md"}
COMMITLINT = (
    "commitlint.config.js", "commitlint.config.cjs", "commitlint.config.mjs", "commitlint.config.ts",
    ".commitlintrc", ".commitlintrc.json", ".commitlintrc.yml", ".commitlintrc.yaml",
    ".commitlintrc.js", ".commitlintrc.cjs",
)


def fence(section: str, edge: str) -> str:
    return f"<!-- project-harness:{section}:{edge} -->"


def git(root: Path, *args: str, stdin: str = "") -> str | None:
    """Every git call goes through here: paths survive in any encoding. Pass -z when git prints a list of paths,
    or it quotes the ones with non-ASCII characters."""
    try:
        out = subprocess.run(["git", "-C", str(root), *args], input=os.fsencode(stdin), capture_output=True, check=True)
    except (OSError, subprocess.CalledProcessError):
        return None
    return os.fsdecode(out.stdout).rstrip("\n")


def default_root() -> Path:
    top = git(Path.cwd(), "rev-parse", "--show-toplevel")
    return Path(top) if top else Path.cwd()


# --- extract -----------------------------------------------------------------


def find(root: Path, names: tuple[str, ...], dirs: bool = False) -> list[Path]:
    """Matches within SEARCH_DEPTH levels, shallowest first; hidden and build-output directories are skipped."""
    hits = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel = Path(dirpath).relative_to(root)
        depth = len(rel.parts)
        pool = dirnames if dirs else filenames
        hits += [Path(dirpath) / n for n in pool if any(Path(n).match(p) for p in names)]
        dirnames[:] = sorted(
            d for d in dirnames
            if depth < SEARCH_DEPTH and not d.startswith(".") and d not in SKIP_DIRS and not d.endswith(".xcodeproj")
        )
    return sorted(hits, key=lambda p: (len(p.relative_to(root).parts), str(p)))


def indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def plain(value: str) -> str:
    v = value.strip()
    if v[:1] in ("'", '"') and v.find(v[0], 1) > 0:
        return v[1 : v.find(v[0], 1)]
    return re.sub(r"\s+#.*$", "", v)


def scalar(value: str, following: list[str]) -> str:
    """A YAML scalar: inline plain/quoted, or a `|` / `>` block taken verbatim (folding is not applied)."""
    v = value.strip()
    if v[:1] in ("|", ">"):
        cut = min((indent(l) for l in following if l.strip()), default=0)
        return "\n".join(l[cut:] for l in following).strip()
    return plain(v)


def deeper(lines: list[str], start: int, than: int) -> list[str]:
    out = []
    for line in lines[start:]:
        if line.strip() and indent(line) <= than:
            break
        out.append(line)
    while out and not out[-1].strip():
        out.pop()
    return out


KEY_RE = re.compile(r"^(\s*)([^\s:#'\"-][^:#]*?|'[^']*'|\"[^\"]*\"):(?:\s+(.*))?$")


def yaml_scripts(text: str) -> list[tuple[str, str]]:
    """Entries of the top-level `scripts:` map, as (name, command).

    Handles `name: cmd`, block scalars, and nested maps whose `run:` or `exec:` holds the command (melos).
    Not handled: flow mappings, anchors and aliases, multi-document files, keys containing `:` or `#`.
    """
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if re.match(r"^scripts:\s*(#.*)?$", l)), None)
    if start is None:
        return []
    block = deeper(lines, start + 1, 0)
    keyed = [l for l in block if l.strip() and not l.lstrip().startswith("#")]
    if not keyed:
        return []
    col = indent(keyed[0])
    out = []
    for i, line in enumerate(block):
        m = KEY_RE.match(line)
        if not m or len(m.group(1)) != col:
            continue
        name, value = plain(m.group(2)), m.group(3) or ""
        following = deeper(block, i + 1, col)
        if value.strip():
            run = scalar(value, following)
        else:
            run = ""
            for j, sub in enumerate(following):
                n = KEY_RE.match(sub)
                if n and n.group(2) in ("run", "exec") and n.group(3):
                    run = scalar(n.group(3), deeper(following, j + 1, len(n.group(1))))
                    break
        if run:
            out.append((name, run))
    return out


RUN_RE = re.compile(r"^(\s*)(-\s+)?run:(?:\s+(.*))?$")


def workflow_runs(text: str) -> list[tuple[str, str]]:
    """`run:` steps of a GitHub Actions workflow, as (step name, command); a `run:` holding a map (defaults) is skipped."""
    lines = text.splitlines()
    out = []
    for i, line in enumerate(lines):
        m = RUN_RE.match(line)
        if not m or not (m.group(3) or "").strip():
            continue
        col = len(m.group(1)) + (len(m.group(2)) if m.group(2) else 0)
        run = scalar(m.group(3), deeper(lines, i + 1, col))
        out.append((step_name(lines, i, col), run))
    return out


def step_name(lines: list[str], at: int, col: int) -> str:
    """The `name:` of the sequence item holding line `at`, whose keys sit at column `col`."""
    if col < 2:
        return ""
    dash = re.compile(rf"^ {{{col - 2}}}-\s")
    start = at
    while not dash.match(lines[start]):
        start -= 1
        if start < 0 or (lines[start].strip() and indent(lines[start]) < col - 2):
            return ""
    for k in range(start, len(lines)):
        line = lines[k]
        if k > start and line.strip() and indent(line) < col:
            break
        m = re.match(r"^\s*(?:-\s+)?name:\s+(.*)$", line)
        if m and (k == start or indent(line) == col):
            return plain(m.group(1))
    return ""


MAKE_RE = re.compile(r"^([^\s:#=.$][^:#=]*?)\s*:(?!:?=)")


def make_targets(text: str) -> list[str]:
    out = []
    for line in text.splitlines():
        m = MAKE_RE.match(line)
        if m:
            out += [t for t in m.group(1).split() if "%" not in t and "$" not in t and t not in out]
    return out


def fvm_version(root: Path, read) -> str | None:
    for rel, key in ((".fvmrc", "flutter"), (".fvm/fvm_config.json", "flutterSdkVersion")):
        if (root / rel).is_file():
            try:
                value = json.loads(read(rel)).get(key)
            except (json.JSONDecodeError, AttributeError):
                value = None
            if isinstance(value, str):
                return value
    return None


def extract(root: Path) -> dict:
    sources: dict[str, str] = {}

    def read(rel: str) -> str:
        data = (root / rel).read_bytes()
        sources[rel] = hashlib.sha256(data).hexdigest()
        return data.decode("utf-8", errors="replace")

    def rel(p: Path) -> str:
        return p.relative_to(root).as_posix()

    pubspec = read("pubspec.yaml") if (root / "pubspec.yaml").is_file() else ""
    flutter = bool(re.search(r"^\s+sdk:\s*flutter\b", pubspec, re.M))
    other = [n for n in ("package.json", "pyproject.toml") if (root / n).is_file()]
    if pubspec and not flutter:
        other.insert(0, "pubspec.yaml")
    stack = {
        "flutter": flutter,
        "fvm": fvm_version(root, read),
        "swift_package": (root / "Package.swift").is_file(),
        "xcodeprojs": [rel(p) for p in find(root, ("*.xcodeproj",), dirs=True)],
        "other": other,
    }
    if stack["swift_package"]:
        read("Package.swift")

    commands = []
    for name in ("Makefile", "makefile", "GNUmakefile"):
        if (root / name).is_file():
            commands += [{"source": name, "name": t, "run": f"make {t}"} for t in make_targets(read(name))]
            break
    if pubspec:
        commands += [{"source": "pubspec.yaml", "name": n, "run": r} for n, r in yaml_scripts(pubspec)]
    if (root / "melos.yaml").is_file():
        commands += [{"source": "melos.yaml", "name": n, "run": r} for n, r in yaml_scripts(read("melos.yaml"))]
    wf = root / ".github" / "workflows"
    if wf.is_dir():
        for path in sorted(p for p in wf.iterdir() if p.suffix in (".yml", ".yaml") and p.is_file()):
            seen = set()
            for n, r in workflow_runs(read(rel(path))):
                if r not in seen:
                    seen.add(r)
                    commands.append({"source": rel(path), "name": n, "run": r})

    config = {}
    for key, names in (
        ("analysis_options.yaml", ("analysis_options.yaml",)),
        (".swiftlint.yml", (".swiftlint.yml",)),
        ("commitlint", COMMITLINT),
    ):
        hits = find(root, names)
        if hits:
            config[key] = rel(hits[0])
    hits = [p for d in ("", ".github", "docs") for p in sorted((root / d).glob("CONTRIBUTING*")) if p.is_file()]
    if hits:
        config["CONTRIBUTING"] = rel(hits[0])
    for path in config.values():
        read(path)

    docs, _ = agent_docs(root, read)

    return {
        "root": str(root),
        "stack": stack,
        "commands": commands,
        "config": config,
        "layout": layout(root),
        "agent_docs": docs,
        "sources": dict(sorted(sources.items())),
    }


def agent_docs(root: Path, read) -> tuple[list[dict], bool]:
    """Team instruction files with whether Claude Code loads each, and whether AGENTS.md needs our import.

    CLAUDE.md and .claude/CLAUDE.md always load. CLAUDE.local.md turns off Claude Code's default AGENTS.md loading,
    so AGENTS.md loads only through our import (needed when neither team CLAUDE file exists) or one in a team file.
    The import match is a token search outside HTML comments, code blocks and code spans, where Claude Code skips
    imports. It misses absolute, `~/` and chained imports and the `claude-md-and-agents-md` setting. A miss only
    makes Facts repeat what AGENTS.md states.
    """
    texts = {n: read(n) for n in ("CLAUDE.md", AGENTS, ".claude/CLAUDE.md") if (root / n).is_file()}
    team = [n for n in TEAM_FILES if n in texts]
    needs_import = AGENTS in texts and not team
    docs = [{"path": n, "loaded": True} for n in team]
    if AGENTS in texts:
        imported = any(re.search(rf"(?<![\w`])@{TEAM_FILES[n]}(?!\S)", import_text(texts[n])) for n in team)
        docs.append({"path": AGENTS, "loaded": needs_import or imported})
    return docs, needs_import


def import_text(text: str) -> str:
    """Markdown with HTML comments, fenced code blocks and indented code blocks removed.

    An unclosed comment or fence runs to the end of the file, as in CommonMark.
    """
    text = re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.S)
    kept, fence, after_blank = [], None, True
    for line in text.splitlines():
        if fence:
            if re.match(" {0,3}" + fence + fence[0] + r"*\s*$", line):
                fence = None
        elif m := re.match(r" {0,3}(`{3,}(?!.*`)|~{3,})", line):
            fence = m.group(1)
        elif not (after_blank and re.match(r" {4}|\t", line)):
            after_blank = not line.strip()
            kept.append(line)
    return "\n".join(kept)


def layout(root: Path) -> list[str]:
    dirs = sorted(p.name for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    # Composed as well: macOS git matches ignore patterns against composed names, whatever the disk holds.
    forms = {d: {d, unicodedata.normalize("NFC", d)} for d in dirs}
    # No trailing slash: git refuses `link/` on a symlink and drops the rest of the query with it.
    # None is both "nothing ignored" and "not a repo"; every directory stays either way.
    ignored = git(root, "check-ignore", "-z", "--stdin", stdin="".join(f + "\0" for fs in forms.values() for f in fs))
    drop = set((ignored or "").split("\0"))
    return [d for d in dirs if not forms[d] & drop]


# --- CLAUDE.local.md ---------------------------------------------------------


def skeleton(notes: str) -> str:
    parts = [f"## {HEADINGS[s]}\n\n{fence(s, 'begin')}\n{fence(s, 'end')}\n\n" for s in SECTIONS]
    return "".join(parts) + "## Notes\n\n" + notes


def region(text: str, section: str) -> tuple[int, int]:
    """Offsets of the body between a section's fences: after the begin line, up to the end line."""
    begin, end = fence(section, "begin"), fence(section, "end")
    if text.count(begin) != 1 or text.count(end) != 1:
        raise SystemExit(f"{LOCAL}: expected exactly one {begin} and one {end}; fix the markers by hand.")
    b = text.index(begin) + len(begin) + 1
    e = text.index(end)
    if e < b:
        raise SystemExit(f"{LOCAL}: {end} comes before {begin}; fix the markers by hand.")
    return b, e


def stored_sources(text: str) -> dict[str, str]:
    b, e = region(text, "facts")
    m = SOURCES_RE.search(text[b:e])
    return json.loads(m.group(1)) if m else {}


def managed(text: str) -> bool:
    return fence("facts", "begin") in text


def splice(text: str, section: str, draft: str, append: bool, sources: dict[str, str] | None) -> str:
    if not managed(text):
        text = skeleton(text)
    for s in SECTIONS:
        region(text, s)
    b, e = region(text, section)
    body = draft.lstrip("\n").rstrip()
    if append:
        old = text[b:e].rstrip()
        have = {l.strip() for l in old.splitlines()}
        new = [l for l in body.splitlines() if l.strip() and l.strip() not in have]
        body = "\n".join(([old] if old else []) + new)
    head = ""
    if sources is not None:
        head = f"<!-- project-harness:sources {json.dumps(sources, sort_keys=True, separators=(',', ':'))} -->\n"
    return text[:b] + head + (body + "\n" if body else "") + text[e:]


def with_imports(text: str, lines: list[str]) -> str:
    """Set the imports fence's body, adding the fence at the top of the file when it has none."""
    begin, end = fence("imports", "begin"), fence("imports", "end")
    if begin not in text and end not in text:
        text = f"{begin}\n{end}\n\n" + text
    b, e = region(text, "imports")
    return text[:b] + "".join(l + "\n" for l in lines) + text[e:]


def read_bytes_as_text(path: Path) -> str:
    """The file's bytes as text that encodes back to the same bytes: no newline translation, and bytes that are not
    UTF-8 survive as surrogates. Decoding any other way rewrites the user's Notes (CRLF, other encodings)."""
    return path.read_bytes().decode("utf-8", "surrogateescape") if path.is_file() else ""


def write_atomic(path: Path, content: str) -> bool:
    """Replace the file atomically; a symlink is written through to its target and stays a link."""
    path = path.resolve()
    data = content.encode("utf-8", "surrogateescape")
    if path.is_file() and path.read_bytes() == data:
        return False
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.chmod(tmp, path.stat().st_mode & 0o777 if path.exists() else 0o644)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return True


def ensure_lines(path: Path, lines: tuple[str, ...]) -> list[str]:
    text = read_bytes_as_text(path)
    have = {l.strip() for l in text.splitlines()}
    missing = [l for l in lines if l not in have]
    if missing:
        path.parent.mkdir(parents=True, exist_ok=True)
        sep = "" if not text or text.endswith("\n") else "\n"
        write_atomic(path, text + sep + "".join(l + "\n" for l in missing))
    return missing


def ensure_excluded(root: Path) -> dict:
    added = {}
    exclude = git(root, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude")
    if exclude:
        added[".git/info/exclude"] = ensure_lines(Path(exclude), (LOCAL, ".worktreeinclude"))
    else:
        print(f"project-harness: {root} is not a git repository; {LOCAL} was not excluded.", file=sys.stderr)
    added[".worktreeinclude"] = ensure_lines(root / ".worktreeinclude", (LOCAL,))
    return added


# --- commands ----------------------------------------------------------------


def cmd_check(root: Path) -> dict:
    text = read_bytes_as_text(root / LOCAL)
    if not managed(text):
        return {"missing": True, "changed": [], "added": [], "removed": []}
    stored, current = stored_sources(text), extract(root)["sources"]
    return {
        "changed": sorted(k for k in stored.keys() & current.keys() if stored[k] != current[k]),
        "added": sorted(current.keys() - stored.keys()),
        "removed": sorted(stored.keys() - current.keys()),
    }


def cmd_apply(root: Path, section: str, source: str, append: bool) -> dict:
    draft = sys.stdin.read() if source == "-" else Path(source).read_text(encoding="utf-8")
    if "<!-- project-harness:" in draft:
        raise SystemExit("project-harness: the draft contains a project-harness marker; send only the section body.")
    path = root / LOCAL
    text = read_bytes_as_text(path)
    sources = extract(root)["sources"] if section == "facts" else None
    _, needs_import = agent_docs(root, lambda rel: (root / rel).read_text(encoding="utf-8", errors="replace"))
    imports = [f"@{AGENTS}"] if needs_import else []
    written = write_atomic(path, with_imports(splice(text, section, draft, append, sources), imports))
    return {"file": str(path), "written": written, "imports": imports, "added_lines": ensure_excluded(root)}


def main() -> None:
    root_help = "repo root (default: the work tree holding the cwd)"
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, help=root_help)
    # SUPPRESS: a subcommand default would overwrite a --root given before the subcommand.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--root", type=Path, default=argparse.SUPPRESS, help=root_help)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("extract", parents=[common])
    sub.add_parser("check", parents=[common])
    apply = sub.add_parser("apply", parents=[common])
    apply.add_argument("--section", choices=SECTIONS, required=True)
    apply.add_argument("--from", dest="source", required=True, help="draft file, or - for stdin")
    apply.add_argument("--append", action="store_true", help="add only the draft's lines not already present")
    args = parser.parse_args()
    root = (args.root or default_root()).resolve()
    if args.cmd == "extract":
        result = extract(root)
    elif args.cmd == "check":
        result = cmd_check(root)
    else:
        result = cmd_apply(root, args.section, args.source, args.append)
    json.dump(result, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
