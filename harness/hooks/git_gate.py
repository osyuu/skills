# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""PreToolUse(Bash)：難以收回的 git 動作先問使用者。

涵蓋 push（對外）與會丟掉本機改動的 reset --hard、clean -f、branch -D、
checkout/restore 整個工作區。只回 `ask`：使用者要做時按一下就過。
寧可誤問，不可漏問。
"""

import json
import re
import sys

# git 與子指令之間允許全域選項（`git -C dir push`、`git --no-pager push`）。
GIT = re.compile(
    r"(?:^|[\s;&|()`$])git"
    r"(?:\s+(?:-[cC]\s+\S+|--[\w-]+(?:=\S+)?))*"
    r"\s+([\w-]+)"
)


def push_kind(args: str) -> str:
    if re.search(r"\s(?:-f|--force(?:-with-lease)?(?:=\S+)?|--mirror)\b|\s\+\S", args):
        return "強制 push（會覆寫遠端歷史）"
    if re.search(r"\s(?:-d|--delete)\b|\s:\S", args):
        return "刪除遠端 ref"
    return "push（對外動作）"


def classify(sub: str, args: str) -> str | None:
    if sub == "push":
        return push_kind(args)
    if sub == "reset" and re.search(r"\s--hard\b", args):
        return "reset --hard（丟掉未 commit 的改動）"
    if sub == "clean" and re.search(r"\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\b", args):
        return "clean -f（刪掉未追蹤的檔案）"
    if sub == "branch" and (
        re.search(r"\s-[a-zA-Z]*D", args)
        or (re.search(r"\s--delete\b", args) and re.search(r"\s--force\b", args))
    ):
        return "branch -D（強制刪除可能未合併的分支）"
    if sub in ("checkout", "restore") and re.search(r"\s(?:--\s+)?\.(?=\s|$)", args):
        return f"{sub} .（丟掉整個工作區的改動）"
    return None


def decide(command: str) -> dict | None:
    for m in GIT.finditer(command):
        args = re.split(r"[;&|]", command[m.end():], maxsplit=1)[0]
        kind = classify(m.group(1), args)
        if kind:
            return {
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "ask",
                    "permissionDecisionReason": f"osyuu-harness：{kind}難以收回，需要你確認。",
                }
            }
    return None


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    command = (payload.get("tool_input") or {}).get("command") or ""
    out = decide(command)
    if out:
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
