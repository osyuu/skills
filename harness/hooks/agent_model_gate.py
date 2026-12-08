# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""PreToolUse(Agent)：sub-agent 不跑 Fable。

擋兩種情況，都回 `deny` 並說明怎麼改（改一個參數就過，不會形成修正迴圈）：
  1. 明確指定 Fable。
  2. 沒指定 model（或開 fork），而主對話正在用 Fable——這時它會沿用主對話的模型。

主對話的模型從 transcript 最後一則主線 assistant 訊息讀；讀不到就放行，
因為判斷不了的事不該由 hook 擋。
"""

import json
import os
import sys

TAIL_BYTES = 512 * 1024


def main_model(transcript_path: str) -> str | None:
    try:
        with open(transcript_path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - TAIL_BYTES))
            lines = fh.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if entry.get("type") != "assistant" or entry.get("isSidechain"):
            continue
        model = (entry.get("message") or {}).get("model")
        if model and not model.startswith("<"):
            return model
    return None


def deny(reason: str) -> dict:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": f"osyuu-harness: {reason}",
        }
    }


def decide(tool_input: dict, current: str | None) -> dict | None:
    model = (tool_input.get("model") or "").lower()
    if "fable" in model:
        return deny("Set model to opus (or lower) and dispatch again: sub-agents are capped at Opus.")
    inherits = not model or tool_input.get("subagent_type") == "fork"
    if inherits and current and "fable" in current.lower():
        if tool_input.get("subagent_type") == "fork":
            return deny("Dispatch a regular sub-agent with model: opus instead: a fork always inherits the main thread's model, and the main thread is Fable.")
        return deny("Set model: opus (or lower) explicitly and dispatch again: unset, it inherits the main thread's model, and the main thread is Fable.")
    return None


def main() -> None:
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    tool_input = payload.get("tool_input") or {}
    current = main_model(payload.get("transcript_path") or "")
    out = decide(tool_input, current)
    if out:
        print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
