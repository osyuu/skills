# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""SessionStart：把 git 狀態當事實交給模型，不做任何限制。

只給查得到的事實（分支、是否為預設分支、領先/落後、未 commit 的檔數），
不給建議——要不要開分支是模型與使用者的判斷。
不在 git repo 裡就什麼都不輸出。
"""

import json
import subprocess
import sys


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


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        payload = {}
    lines = facts(payload.get("cwd") or ".")
    if not lines:
        return
    context = "osyuu-harness session-start facts (a snapshot at session start; they change later):\n- " + "\n- ".join(lines)
    print(json.dumps({
        "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context}
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
