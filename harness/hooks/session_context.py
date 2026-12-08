# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""SessionStart：注入使用者的全域規範，不做任何限制。

全域規範放在 plugin 裡（`global-rules.md`），各台重跑 bootstrap/install.sh 時只拿到已推上去的版本，
不靠 `~/.claude/CLAUDE.md` 的 symlink。additionalContext 上限 10,000 字元且無法調高，
超過時截斷規範並在開頭說明。
"""

import json
import os
import sys

CAP = 10_000
RULES_HEADER = (
    "The user's global working rules, delivered by the osyuu-harness plugin in place of "
    "~/.claude/CLAUDE.md. They carry the same authority as a user CLAUDE.md; a project's "
    "own CLAUDE.md / AGENTS.md overrides them where the two conflict.\n\n"
)


def rules() -> str | None:
    root = os.environ.get("CLAUDE_PLUGIN_ROOT") or os.path.join(os.path.dirname(__file__), "..")
    try:
        with open(os.path.join(root, "global-rules.md"), encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return None


def context() -> str:
    body = rules()
    if body is None:
        return "osyuu-harness: global-rules.md is missing from the plugin; the user's global rules were not loaded."
    room = CAP - len(RULES_HEADER)
    if len(body) > room:
        note = "osyuu-harness: the global rules exceed the 10,000-character hook cap and are cut short below.\n\n"
        body = note + body[: max(0, room - len(note))]
    return RULES_HEADER + body


def main() -> None:
    print(json.dumps({
        "hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": context()}
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
