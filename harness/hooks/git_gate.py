# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""PreToolUse(Bash)：救不回來的 git 動作先問使用者；commit message 格式不對就擋。

問（`ask`，使用者按一下就過）：覆寫或刪除遠端歷史的 push（強制 push、刪遠端 ref、--prune），
以及丟掉未 commit 改動的 reset --hard、
clean -f、checkout/restore 整個工作區。寧可誤問，不可漏問：整條指令照字面掃，引號裡的也算。
一般 push 放行：推錯了能再推 revert 或刪掉 branch。其餘 git 一律放行。

擋（`deny`，改 message 就過）：subject 不符全域規範的 Conventional Commits。
commit 落在的 repo 設了 `git config --local osyuu.commitPattern` 時，改成 subject 要符合那個
regex（re.search），不查 Conventional Commits；regex 寫壞或不是 UTF-8 就擋下並說是 pattern 壞了。
落在哪個 repo：hook 給的 cwd，再依序套同一條指令裡前面 subshell 外的 `cd <字面路徑>` 與 `git -C <字面路徑>`。
其他換目錄的寫法（路徑不是字面、帶旗標或重導向的 `cd`、`cd -`、pushd/popd、subshell 裡的 `cd`、
GIT_DIR、--git-dir）讓落點不確定：subject 符合 Conventional Commits 或任一候選 repo 的 pattern 就放行，
候選是 hook 的 cwd 加上讀得出的每個路徑。不憑猜的 repo 擋：沒設 pattern 會放行的指令，設了也照樣放行。
寧可漏擋，不可誤擋：只認在指令開頭位置的 `git commit`，只認字面看得到的 message
（-m、heredoc）；帶 `$` 的、-F 檔案、開編輯器都放行。只查格式，不查英文或「why」。
同一條指令裡 deny 優先於 ask：先問了強制 push，按下去會連格式不對的 commit 一起跑。
"""

import json
import os
import re
import shlex
import subprocess
import sys

# 子指令前允許全域選項（`git -C dir push`、`git --no-pager push`）。
GIT_OPTS = r"(?:\s+(?:-[cC]\s+\S+|-[pP]|--[\w-]+(?:=\S+)?))*\s+([\w-]+)"
# ask 用：git 前面任何邊界都算，包括引號。
GIT_ANYWHERE = re.compile(r"(?:^|[\s;&|()`$\"'])git" + GIT_OPTS)
# deny 用：git 必須是這一段指令的第一個字（前面只容環境變數指派）。
GIT_AT_START = re.compile(r"^\s*(?:\w+=\S*\s+)*git" + GIT_OPTS)


# 參數開頭：空白之後，可再接一個開引號；收尾引號後面的字（"$b":x）不算。短旗標可合併（-fu、-uf）；-o 吃掉後面的字當值，所以 o 之後的字母不算。
ARG = r"\s[\"']?"
SHORT = r"-[a-np-zA-Z46]*{}[a-zA-Z46]*"
# git 接受不歧義的長旗標縮寫：--del、--m、--pru 都照樣生效。
FORCE = re.compile(rf"{ARG}(?:{SHORT.format('f')}|--force(?:-with-lease)?(?:=\S+)?|--m(?:i(?:r(?:r(?:or?)?)?)?)?)\b|{ARG}\+\S")
DELETE = re.compile(rf"{ARG}(?:{SHORT.format('d')}|--de(?:l(?:e(?:te?)?)?)?|--pru(?:ne?)?)\b|{ARG}:\S")


def push_kind(args: str) -> str | None:
    if FORCE.search(args):
        return "強制 push（會覆寫遠端歷史）"
    if DELETE.search(args):
        return "刪除遠端 ref"
    return None


def classify(sub: str, args: str) -> str | None:
    if sub == "push":
        return push_kind(args)
    if sub == "reset" and re.search(r"\s--hard\b", args):
        return "reset --hard（丟掉未 commit 的改動）"
    if sub == "clean" and re.search(r"\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\b", args):
        return "clean -f（刪掉未追蹤的檔案）"
    if sub in ("checkout", "restore") and re.search(r"\s(?:--\s+)?\.(?=\s|$)", args):
        staged_only = (
            sub == "restore"
            and re.search(r"\s(?:--staged|-S)\b", args)
            and not re.search(r"\s(?:--worktree|-W)\b", args)
        )
        if not staged_only:
            return f"{sub} .（丟掉整個工作區的改動）"
    return None


def segments(command: str) -> list[str]:
    """照 shell 的引號與 heredoc 把指令切成一段段簡單指令；heredoc 內文跟著它那一段。
    沒被引號包住的 `(`、`)` 自成一段，讓 commit_target 看得出哪個 `cd` 在 subshell 裡。"""
    out, cur, quote, heredocs = [], [], None, []
    i = 0
    while i < len(command):
        c = command[i]
        if quote:
            cur.append(c)
            if c == "\\" and quote == '"' and i + 1 < len(command):
                cur.append(command[i + 1])
                i += 1
            elif c == quote:
                quote = None
            i += 1
            continue
        if c == "\\" and i + 1 < len(command):
            cur.append(command[i : i + 2])
            i += 2
            continue
        if c in "'\"":
            quote = c
            cur.append(c)
            i += 1
            continue
        h = re.match(r"<<-?\s*(['\"]?)(\w+)\1", command[i:])
        if h:
            heredocs.append(h.group(2))
            cur.append(h.group(0))
            i += len(h.group(0))
            continue
        if c == "\n" and heredocs:
            j = i + 1
            for word in heredocs:
                end = re.compile(rf"^\s*{re.escape(word)}\s*$", re.M).search(command, j)
                j = end.end() if end else len(command)
            cur.append(command[i:j])
            heredocs, i = [], j
            continue
        if c in ";&|()\n":
            out.append("".join(cur))
            if c in "()":
                out.append(c)
            cur = []
            i += 1
            continue
        cur.append(c)
        i += 1
    out.append("".join(cur))
    return [s for s in out if s.strip()]


TYPES = "feat|fix|refactor|test|docs|chore|ci|perf|build"
SUBJECT = re.compile(rf"^(?:{TYPES})(?:\([^()\s]+\))?: \S")
BANG = re.compile(r"^\w+(?:\([^()]*\))?!:")
GIT_GENERATED = ("Merge ", 'Revert "', "fixup! ", "squash! ", "amend! ")
HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n(.*?)\n\s*\2\b", re.S)
MESSAGE = re.compile(
    r"\s(?:-[a-zA-Z]*m|--message)(?:=|\s*)"
    r"(?:\"((?:[^\"\\]|\\.)*)\"|'([^']*)'|([^\s\"']+))"
)


def first_line(text: str) -> str:
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    return lines[0] if lines else ""


def subject(args: str) -> str | None:
    """字面看得到的 commit subject；看不到就回 None。"""
    m = MESSAGE.search(args)
    if m:
        text = next(g for g in m.groups() if g is not None)
        if not text.lstrip().startswith("$("):
            return None if "$" in text else first_line(text)
    if m or re.search(r"\s(?:-F|--file)(?:=|\s+)-(?=\s|$)", args):
        h = HEREDOC.search(args)
        if h:
            line = first_line(h.group(3))
            return None if not h.group(1) and "$" in line else line
    return None


PATTERN_KEY = "osyuu.commitPattern"
CD = re.compile(r"^\s*cd\s+(.+?)\s*$", re.S)
DIR_CHANGE = re.compile(r"(?:^|\s)(?:cd|pushd|popd)(?=\s|$)(.*)", re.S)
DASH_C = re.compile(r"\s-C\s+(\S+)")
GIT_DIR = re.compile(r"(?:^|\s)(?:GIT_DIR|--git-dir)=(\S*)")


def literal_paths(text: str) -> list[str | None]:
    """Each shell word of text as a path; None for a flag, a redirection or an expansion."""
    try:
        words = shlex.split(text)
    except ValueError:
        return [None]
    return [None if re.match(r"-|.*[$`<>]", w, re.S) else os.path.expanduser(w) for w in words]


def literal_path(text: str) -> str | None:
    paths = literal_paths(text)
    return paths[0] if len(paths) == 1 else None


def dir_changes(before: list[str], git_opts: str) -> list[tuple[str | None, bool]]:
    """Each directory change ahead of `git commit`: its path if readable, and whether it surely applies.
    Only a literal `cd <path>` outside a subshell and a literal `-C <path>` surely apply."""
    changes, depth = [], 0
    for seg in before:
        if seg in ("(", ")"):
            depth += 1 if seg == "(" else -1
            continue
        cd = CD.match(seg)
        path = literal_path(cd.group(1)) if cd else None
        if path:
            changes.append((path, depth == 0))
            continue
        m = DIR_CHANGE.search(seg)
        if m:
            changes += [(p, False) for p in literal_paths(m.group(1)) if p] or [(None, False)]
        changes += [(literal_path(v), False) for v in GIT_DIR.findall(seg)]
    for word in DASH_C.findall(git_opts):
        path = literal_path(word)
        changes.append((path, path is not None))
    changes += [(literal_path(v), False) for v in GIT_DIR.findall(git_opts)]
    return changes


def commit_target(cwd: str, before: list[str], git_opts: str) -> list[str | None]:
    """The repos `git commit` may land in. One when every directory change surely applies; otherwise
    the hook cwd, each path read along the way, and None for a repo the gate cannot name."""
    changes = dir_changes(before, git_opts)
    d, candidates = cwd, [cwd]
    for path, _ in changes:
        if path:
            d = os.path.join(d, path)
            candidates.append(d)
    return [d] if all(sure for _, sure in changes) else candidates + [None]


def commit_pattern(repo: str) -> bytes | None:
    try:
        out = subprocess.run(["git", "-C", repo, "config", "--local", "--get", PATTERN_KEY], capture_output=True)
    except (OSError, ValueError):
        return None
    # Only the newline git appends is stripped: a pattern may end in a significant space.
    value = out.stdout.removesuffix(b"\n") if out.returncode == 0 else b""
    return value or None


def format_problem(s: str, pattern: bytes | None) -> str | None:
    if pattern:
        try:
            text = pattern.decode()
            matched = re.search(text, s)
        except (UnicodeDecodeError, re.error, RecursionError, OverflowError) as e:
            return (
                f"this repo's {PATTERN_KEY} `{pattern.decode(errors='backslashreplace')}` is not a valid regex ({e}). Fix it with "
                f"`git config --local {PATTERN_KEY} '<regex>'` or drop it with `git config --local --unset {PATTERN_KEY}`, then commit again."
            )
        if not matched:
            return (
                f"commit message '{s}' does not match this repo's commit pattern `{text}` "
                f"(git config --local {PATTERN_KEY}). Rewrite the subject to match, then commit again."
            )
        return None
    if BANG.match(s):
        return f"commit message '{s}' marks a breaking change with `!`. Drop the `!` and put `BREAKING CHANGE:` in the body, then commit again."
    if not SUBJECT.match(s):
        return (
            f"commit message '{s}' is not Conventional Commits. Rewrite the subject as `<type>(<scope>): <subject>` "
            f"with type one of {TYPES.replace('|', ' | ')}, scope optional, one space after the colon, then commit again."
        )
    return None


def commit_problem(args: str, repos: list[str | None]) -> str | None:
    """A repo of None is one the gate cannot name, held to Conventional Commits as before the pattern existed."""
    s = subject(args)
    if s is None or s.startswith(GIT_GENERATED):
        return None
    problems = []
    for repo in repos:
        problem = format_problem(s, commit_pattern(repo) if repo else None)
        if problem is None:
            return None
        if problem not in problems:
            problems.append(problem)
    if len(problems) == 1:
        return problems[0]
    options = " ".join(f"({n}) {p}" for n, p in enumerate(problems, 1))
    return f"the gate cannot tell which repo this commit lands in; a subject that fits any of them passes. {options}"


def verdict(decision: str, reason: str) -> dict:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
            "permissionDecisionReason": reason,
        }
    }


def decide(command: str, cwd: str) -> dict | None:
    segs = segments(command)
    for i, seg in enumerate(segs):
        m = GIT_AT_START.match(seg)
        if m and m.group(1) == "commit":
            problem = commit_problem(" " + seg[m.end():], commit_target(cwd, segs[:i], seg[: m.start(1)]))
            if problem:
                return verdict("deny", f"osyuu-harness: {problem}")
    for m in GIT_ANYWHERE.finditer(command):
        args = re.split(r"[;&|]|(?<!\\)\n", command[m.end():], maxsplit=1)[0]
        kind = classify(m.group(1), args)
        if kind:
            return verdict("ask", f"osyuu-harness：{kind}難以收回，需要你確認。")
    return None


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    command = (payload.get("tool_input") or {}).get("command") or ""
    out = decide(command, payload.get("cwd") or os.getcwd())
    if out:
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
