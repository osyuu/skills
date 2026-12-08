# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""SessionStart：注入使用者的全域規範，再把 git 狀態當事實交給模型，不做任何限制。

全域規範放在 plugin 裡（`global-rules.md`），隨 `/plugin update` 只拿到已推上去的版本，
不靠 `~/.claude/CLAUDE.md` 的 symlink。additionalContext 上限 10,000 字元且無法調高，
超過時截斷規範並在開頭說明，git 事實一定保留。
git 事實只給查得到的（分支、是否為預設分支、領先/落後、未 commit 的檔數），不給建議。
"""

import json
import os
import subprocess
import sys

CAP = 10_000
RULES_HEADER = (
    "The user's global working rules, delivered by the osyuu-harness plugin in place of "
    "~/.claude/CLAUDE.md. They carry the same authority as a user CLAUDE.md; a project's "
    "own CLAUDE.md / AGENTS.md overrides them where the two conflict.\n\n"
)


def git(*args: str, cwd: str) -> str | None:
    try:
        r = subprocess.run(
            ["git", *args], cwd=cwd, capture_output=True, text=True, timeout=5
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def facts(cwd: str) -> list[str]:
    if git("rev-parse", "--is-inside-work-tree", cwd=cwd) != "true":
        return []
    out = []
    branch = git("branch", "--show-current", cwd=cwd) or "(detached HEAD)"
    default = git("symbolic-ref", "--short", "refs/remotes/origin/HEAD", cwd=cwd)
    default = default.split("/", 1)[1] if default and "/" in default else None
    line = f"Branch: {branch}"
    if default:
        line += f" (remote default branch: {default}{'; currently on the default branch' if branch == default else ''})"
    out.append(line)

    counts = git("rev-list", "--left-right", "--count", "@{upstream}...HEAD", cwd=cwd)
    if counts:
        behind, ahead = counts.split()
        out.append(f"Versus upstream: {ahead} ahead, {behind} behind (as of the last local fetch)")
    else:
        out.append("No upstream")

    status = git("status", "--porcelain", cwd=cwd)
    if status is not None:
        n = len([l for l in status.splitlines() if l.strip()])
        out.append(f"Uncommitted paths: {n}" if n else "Working tree clean")
    return out


def rules() -> str | None:
    root = os.environ.get("CLAUDE_PLUGIN_ROOT") or os.path.join(os.path.dirname(__file__), "..")
    try:
        with open(os.path.join(root, "global-rules.md"), encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return None


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        payload = {}
    parts = []
    lines = facts(payload.get("cwd") or ".")
    if lines:
        parts.append("osyuu-harness session-start facts (a snapshot at session start; they change later):\n- " + "\n- ".join(lines))
    body = rules()
    if body is None:
        parts.insert(0, "osyuu-harness: global-rules.md is missing from the plugin; the user's global rules were not loaded.")
    else:
        room = CAP - sum(len(p) + 2 for p in parts) - len(RULES_HEADER)
        if len(body) > room:
            note = "osyuu-harness: the global rules exceed the 10,000-character hook cap and are cut short below.\n\n"
            body = note + body[: max(0, room - len(note))]
        parts.insert(0, RULES_HEADER + body)
    context = "\n\n".join(parts)
    print(json.dumps({
        "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context}
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
