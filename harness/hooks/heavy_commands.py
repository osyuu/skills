# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""SessionStart：讓整台機器同時最多只跑兩個重指令（例如 xcodebuild）。不輸出任何字給模型。

  （無參數）                              hook：寫好每個指令的入口，並讓 Bash 呼叫先找到它們
  list                                    印出目前的規則
  add <指令> light|heavy [參數...]        新增或更新一條規則
  remove <指令>                           移除一條規則

規則以指令名為單位。`light`：參數裡有清單中任何一個就不排隊，其餘都排。`heavy`：有清單中任何一個才排隊，其餘都不排。
入口是 heavy_front.sh，排隊與時間上限在 heavy_run.py，PATH 由 heavy_path.sh 決定。
入口放在 plugin 之外的固定位置：plugin 更新後舊資料夾會消失，進行中的 session 仍要叫得到指令。
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

HOOKS = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache" / "osyuu-harness"
FRONTS = CACHE / "bin"  # 每個指令一個資料夾：<指令>/<指令>
PATH_SCRIPT = CACHE / "path.sh"
SLOTS = CACHE / "slots"
SETTINGS = Path.home() / ".config" / "osyuu-harness" / "heavy-commands.json"
MARK = "# osyuu-harness: front of a heavy command"
NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._+-]*")


@dataclass(frozen=True)
class Rule:
    kind: str  # "light" | "heavy"
    words: tuple[str, ...]


BUILT_IN = {
    "xcodebuild": Rule("light", (
        "-usage", "-help", "-version", "-license", "-checkFirstLaunchStatus", "-runFirstLaunch",
        "-list", "-showsdks", "-showdestinations", "-showTestPlans", "-showBuildSettings", "-showBuildSettingsForIndex",
        "-find-executable", "-find-library", "-convert-project", "-create-xcframework", "-exportNotarizedApp",
        "-resolvePackageDependencies", "-prepareDeviceSupport",
        "-downloadPlatform", "-downloadAllPlatforms", "-importPlatform",
        "-downloadComponent", "-importComponent", "-deleteComponent", "-showComponent",
    )),
}


# --- 設定檔 ---


def parse(name: str, entry: object) -> Rule:
    if not NAME.fullmatch(name):
        raise ValueError(f"{name!r} is not a bare command name, and PATH catches nothing else")
    match entry:
        case {"light": list(words)} | {"heavy": list(words)} if len(entry) == 1:
            if all(isinstance(w, str) and w and not re.search(r"[\n\0]", w) for w in words):
                return Rule(next(iter(entry)), tuple(words))
    raise ValueError(f"{name}: needs exactly one of `light` and `heavy`, with a list of arguments")


def load() -> dict[str, Rule]:
    """設定檔讀不懂就丟 ValueError 或 OSError。"""
    try:
        data = json.loads(SETTINGS.read_bytes())
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError("the top level must be an object")
    return {name: parse(name, entry) for name, entry in data.items()}


def write_atomic(path: Path, text: str, mode: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".")
    with open(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
        os.fchmod(fd, mode)
    os.replace(temp, path)


def save(rules: dict[str, Rule]) -> None:
    text = json.dumps({n: {r.kind: r.words} for n, r in sorted(rules.items())}, indent=2, ensure_ascii=False) + "\n"
    write_atomic(SETTINGS.resolve(), text, 0o644)


# --- 入口 ---


def is_front(path: str) -> bool:
    try:
        with open(path, "rb") as fh:
            return MARK.encode() in fh.read(200).splitlines()[1:2]
    except OSError:  # 只能執行、不能讀的檔案。
        return False


def real_command(name: str) -> str | None:
    for folder in os.get_exec_path():
        path = shutil.which(name, path=folder)
        if path and not is_front(path):
            return path
    return None


def front(name: str, rule: Rule, notice: str) -> str:
    values = {
        "mark": MARK, "name": name, "kind": rule.kind, "words": "\n" + "".join(f"{w}\n" for w in rule.words),
        "slots": str(SLOTS), "runner": str(HOOKS / "heavy_run.py"), "notice": notice,
    }
    settings = "".join(f"osyuu_{key}={shlex.quote(value)}\n" for key, value in values.items())
    return f"#!/bin/sh\n{MARK}\n{settings}\n" + (HOOKS / "heavy_front.sh").read_text(encoding="utf-8")


def install() -> None:
    """讓入口符合目前的規則。這裡的 PATH 不是 Bash 呼叫的 PATH，所以不看指令裝了沒有。"""
    try:
        rules, notice = BUILT_IN | load(), ""
    except (OSError, ValueError) as e:
        reason = getattr(e, "strerror", None) or e  # str(OSError) 可能帶有 `error:`，見 heavy_run.py 的 say_no_result。
        rules, notice = dict(BUILT_IN), " ".join(f"{SETTINGS} is ignored, because it cannot be read: {reason}.".split())
    FRONTS.mkdir(parents=True, exist_ok=True)
    for folder in FRONTS.glob("[!.]*"):
        if folder.name not in rules:
            if notice:
                rules[folder.name] = Rule("broken", ())
            else:
                shutil.rmtree(folder, ignore_errors=True)
    files = {FRONTS / n / n: (front(n, r, notice), 0o755) for n, r in rules.items()}
    path_script = (HOOKS / "heavy_path.sh").read_text(encoding="utf-8")
    files[PATH_SCRIPT] = f"#!/bin/sh\nfronts={shlex.quote(str(FRONTS))}\n{path_script}", 0o644
    for path, (text, mode) in files.items():
        if not path.is_file() or path.read_bytes() != text.encode():
            write_atomic(path, text, mode)


# --- 跑法 ---


def hook() -> None:
    sys.stdin.buffer.read()  # 不讀完就結束，Claude Code 寫入大的 payload 時會遇到 broken pipe。
    env_file = os.environ.get("CLAUDE_ENV_FILE")
    install()
    if not env_file:
        return
    # 這行在使用者的 shell 裡跑，選項不明；腳本不在或失敗時，PATH 要保持原樣。
    line = (
        f"if osyuu_path=$(/bin/sh {shlex.quote(str(PATH_SCRIPT))} 2>/dev/null) && [ -n \"$osyuu_path\" ]; "
        'then export PATH="$osyuu_path"; fi; unset osyuu_path\n'
    )
    # resume、/clear、compact 都會再跑一次 hook；別的 hook 也寫這個檔，所以只附加。
    with open(env_file, "a+", encoding="utf-8", errors="surrogateescape") as fh:
        fh.seek(0)
        if line not in fh.read():
            fh.write(line)


def describe(name: str, rule: Rule) -> str:
    words = " ".join(rule.words)
    if rule.kind == "light":
        return f"{name}: waits for a slot" + (f", unless an argument is one of: {words}" if words else " on every call")
    return f"{name}: " + (f"waits for a slot when an argument is one of: {words}" if words else "never waits")


def entries() -> dict[str, Rule]:
    try:
        return load()
    except (OSError, ValueError) as e:
        raise SystemExit(f"heavy-commands: {SETTINGS} cannot be read, so nothing was changed. Fix or delete it: {e}")


def add(name: str, kind: str, words: list[str]) -> None:
    rules = entries()
    try:
        rule = parse(name, {kind: words})
    except ValueError as e:
        raise SystemExit(f"heavy-commands: no entry written. {e}.")
    if not real_command(name):
        raise SystemExit(f"heavy-commands: no entry written. {name} is not an executable on this PATH, so nothing would catch it.")
    found = subprocess.run(["sh", "-c", 'command -v -- "$1"', "sh", name], capture_output=True).stdout
    if b"/" not in found:
        raise SystemExit(f"heavy-commands: no entry written. {name} is built into the shell, which never looks it up on PATH.")
    if rules.get(name) != rule:
        save(rules | {name: rule})
    install()
    print(describe(name, rule))
    print("Applies to every new session, and from its next Bash call on to a session that started with this queue.")


def remove(name: str) -> None:
    rules = entries()
    if name in rules:
        save({n: r for n, r in rules.items() if n != name})
        install()
    print(f"{name}: no entry of its own" + (", so the built-in rule applies" if name in BUILT_IN else ""))


def main() -> None:
    match sys.argv[1:]:
        case []:
            hook()
        case ["list"]:
            print("\n".join(describe(n, r) for n, r in sorted((BUILT_IN | entries()).items())))
        case ["add", name, "light" | "heavy" as kind, *words]:
            add(name, kind, words)
        case ["remove", name]:
            remove(name)
        case _:
            raise SystemExit("usage: heavy_commands.py list | add <command> light|heavy [argument...] | remove <command>")


if __name__ == "__main__":
    main()
