# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""SessionStart、PostToolUse(Bash)：讓 agent 的暫存區有容量上限。不擋任何動作，也不輸出任何字給模型。

三種跑法：
  （無參數）   hook。只看時間戳記，到期就開一個脫離 session 的行程，立刻返回。
  --worker     那個脫離的行程：拿鎖、掃描、刪除。
  --dry-run    印出會刪什麼、其餘為何保留；不看時間戳記，不寫任何檔案。

暫存區是每個 session 的 scratchpad 與每個 job 的 tmp，放進去之前就已判定可丟，所以刪除時不看內容，git repo 也一樣。
只有 `choose` 決定刪什麼，它不碰磁碟；讀磁碟才知道的保留原因先記在 `Item.kept`。
"""

import os
import re
import shutil
import stat
import subprocess
import sys
import time
from contextlib import suppress
from dataclasses import dataclass, replace
from pathlib import Path

CEILING = 30 * 10**9
MIN_SIZE = 100 * 10**6
IDLE = 2 * 3600
SCAN_EVERY = 30 * 60
LOG_CAP = 10**6
CACHE = Path.home() / ".cache" / "osyuu-harness"

# 上次中斷留下的東西只靠名字認，認到就直接刪；名字太短或太普通會誤刪 agent 自己的檔案。
LEFTOVER_NAME = re.compile(r"\.osyuu-harness-reclaim-[0-9a-f]{32}")


@dataclass(frozen=True)
class Item:
    path: Path  # 暫存區的直接子項
    size: int
    last_use: float
    kept: str | None

    @property
    def leftover(self) -> bool:
        return LEFTOVER_NAME.fullmatch(self.path.name) is not None


# --- 決定（不碰磁碟） ---


def why_kept(item: Item, now: float) -> str | None:
    if item.kept or item.leftover:
        return item.kept
    if item.size < MIN_SIZE:
        return "small"
    return "used recently" if now - item.last_use < IDLE else None


def total(items: list[Item]) -> int:
    return sum(i.size for i in items)


def choose(items: list[Item], ceiling: int, now: float) -> list[Item]:
    go, left = [], total(items)
    for item in sorted(items, key=lambda i: (not i.leftover, i.last_use)):
        if why_kept(item, now) is None and (item.leftover or left > ceiling):
            go.append(item)
            left -= item.size
    return go


# --- 讀磁碟 ---


def temp_areas() -> list[Path]:
    # /tmp 在 macOS 本身是 symlink，所以根先解開；根以下再經過 symlink 的就不是我們的暫存區。
    tmp = Path(os.path.realpath(os.environ.get("CLAUDE_CODE_TMPDIR") or "/tmp"))
    config = Path(os.path.realpath(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude"))
    found = [*tmp.glob(f"claude-{os.getuid()}/*/*/scratchpad"), *config.glob("jobs/*/tmp")]
    return [p for p in found if os.path.realpath(p) == str(p) and p.is_dir() and p.lstat().st_uid == os.getuid()]


def open_files() -> set[tuple[int, int]]:
    """這個使用者的行程開著的檔案、工作目錄與執行檔，以 (device, inode) 表示。

    不比對路徑：lsof 會依 locale 把中文與特殊字元改寫，比對不到就等於沒人在用。"""
    with open(__file__, "rb") as probe:
        cmd = ["lsof", "-w", "-n", "-P", "-u", str(os.getuid()), "-F", "Di"]
        out = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=120).stdout
        me = os.fstat(probe.fileno())
    found, device = set(), None
    for line in out.splitlines():
        if line[:1] == b"f":
            device = None
        elif line[:1] == b"D":
            device = int(line[1:], 16)
        elif line[:1] == b"i" and device is not None:
            found.add((device, int(line[1:])))
    # exit code 不可靠：輸出正常時也常是非零。改看它有沒有列出我們自己開著的這個檔。
    if (me.st_dev, me.st_ino) not in found:
        raise RuntimeError("lsof gave no usable output")
    return found


def measure(top: Path, opened: set, counted: set) -> Item | None:
    """不跟隨 symlink。`kept` 只記刪了會出事的原因；已經不在就回 None。"""
    try:
        device = os.lstat(top).st_dev
    except FileNotFoundError:
        return None
    size, last_use, kept, stack = 0, 0.0, None, [os.fspath(top)]
    while stack:
        path = stack.pop()
        try:
            st = os.lstat(path)
            if st.st_dev != device:
                kept = "a volume is mounted inside"
                continue
            if stat.S_ISDIR(st.st_mode):
                stack += [os.path.join(path, n) for n in os.listdir(path)]
        except FileNotFoundError:
            continue
        except OSError as e:
            kept = f"unreadable: {e.strerror}"
            continue
        last_use = max(last_use, st.st_mtime, st.st_ctime)
        if st.st_uid != os.getuid():
            kept = "holds another user's files"
        if (st.st_dev, st.st_ino) in opened:
            kept = "in use"
        if st.st_nlink > 1 and not stat.S_ISDIR(st.st_mode):
            if (st.st_dev, st.st_ino) in counted:
                continue
            counted.add((st.st_dev, st.st_ino))
        size += st.st_blocks * 512
    return Item(top, size, last_use, kept)


def collect() -> list[Item]:
    opened, counted, found = open_files(), set(), []
    for area in temp_areas():
        with suppress(OSError):
            found += [measure(path, opened, counted) for path in sorted(area.iterdir())]
    return [i for i in found if i]


# --- 刪除 ---


def log(line: str) -> None:
    line = line.replace("\n", "\\n")
    # 磁碟滿時寫不進去；若因此中止，就在最需要清理的時候什麼都清不掉。
    with suppress(OSError), open(CACHE / "reclaim.log", "a", encoding="utf-8", errors="surrogateescape") as fh:
        fh.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')}  {line}\n")


def trim_log() -> None:
    path = CACHE / "reclaim.log"
    if path.exists() and path.stat().st_size > LOG_CAP:
        kept = path.read_bytes()[-LOG_CAP // 2:].split(b"\n", 1)[-1]
        path.with_suffix(".tmp").write_bytes(kept)
        path.with_suffix(".tmp").replace(path)


def describe(item: Item) -> str:
    used = time.strftime("%Y-%m-%d %H:%M", time.localtime(item.last_use))
    return f"{item.size / 10**9:.2f} GB  last used {used}  {item.path}"


def make_writable(top: Path) -> None:
    """唯讀目錄（Go 的 module cache）裡的檔案刪不掉，會留下刪到一半的東西。"""
    for folder, _, _ in os.walk(top):
        with suppress(OSError):
            os.chmod(folder, os.lstat(folder).st_mode | 0o700)


def discard(path: Path) -> str | None:
    if path.is_dir() and not path.is_symlink():
        make_writable(path)
        shutil.rmtree(path, ignore_errors=True)
    else:
        path.unlink(missing_ok=True)
    return "could not be deleted completely" if os.path.lexists(path) else None


def linked_worktrees(top: Path) -> list[tuple[Path, Path]]:
    """top 與它的直接子項裡的 linked worktree：（主 repo 的 git 目錄, worktree 的路徑）。"""
    found = []
    for dot_git in [top / ".git", *top.glob("*/.git")]:
        with suppress(OSError):  # 讀不到只是清不了登記，不該因此不刪。
            if dot_git.is_file() and (to := re.fullmatch(rb"gitdir: ([^\0\n]+)/worktrees/[^\0\n/]+\n?", dot_git.read_bytes())):
                found.append((Path(os.path.realpath(dot_git.parent / os.fsdecode(to[1]))), dot_git.parent))
    return found


def unregister(repo: Path, tree: Path) -> None:
    """清掉一個已經不在的 worktree 的登記；留著的話，git 不讓人切換或刪除它的 branch。"""
    # 同一個路徑又有東西，就是 session 剛重建了它；乾淨的 worktree 會被下面的 git 指令連檔案一起刪掉。
    if not repo.is_dir() or os.path.lexists(tree):
        return
    # .git 是 agent 寫的，指到的 repo 不可信，所以不讓它的設定執行東西。繼承來的 GIT_* 會讓 git 改到別的 repo。
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    cmd = ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", f"--git-dir={repo}"]
    # 不用 prune，它會連磁碟沒掛上的 worktree 一起清；也不加 --force，資料夾已不在時用不到。
    cmd += ["worktree", "remove", str(tree)]
    try:
        out = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=60)
        failure = os.fsdecode(out.stderr).strip() if out.returncode else None
    except (OSError, subprocess.TimeoutExpired) as e:
        failure = str(e)
    if failure is not None:
        log(f"worktree still registered in {repo} ({failure})  {tree}")


def remove(item: Item) -> str | None:
    """刪掉一個項目；沒刪成就回傳原因。"""
    if item.leftover:
        log(f"delete leftover  {describe(item)}")
        return discard(item.path)
    # 掃描到現在可能過了好幾分鐘，session 可能又用起這個項目。
    fresh = measure(item.path, open_files(), set())
    if fresh is None:
        return "already gone"
    if fresh.last_use != item.last_use:
        return "changed since the scan"
    if fresh.kept:
        return fresh.kept
    worktrees = linked_worktrees(item.path)
    doomed = item.path.with_name(f".osyuu-harness-reclaim-{os.urandom(16).hex()}")
    item.path.rename(doomed)
    log(f"delete  {describe(item)}")
    # 刪除可能要好幾分鐘，中途被殺的話，下次只剩改過的名字，認不出要清哪個登記；所以先清。
    for repo, tree in worktrees:
        unregister(repo, tree)
    return discard(doomed)


def scan() -> None:
    if not any(a.name == "scratchpad" for a in temp_areas()):
        log("no scratchpad root found")
    skipped: dict[Path, str] = {}
    while True:
        now = time.time()
        items = [replace(i, kept=skipped.get(i.path, i.kept)) for i in collect()]
        # 每輪重新量過再決定；沒刪成的記進 skipped，所以迴圈一定會停。
        plan = choose(items, CEILING, now)
        if not plan:
            break
        for item in plan:
            try:
                failure = remove(item)
            except OSError as e:
                failure = str(e)
            if failure:
                skipped[item.path] = failure
                log(f"not deleted ({failure})  {item.path}")
    if total(items) > CEILING:
        log(f"still over the ceiling: {total(items) / 10**9:.2f} GB, everything left is kept")


# --- 三種跑法 ---


def scanned_recently() -> bool:
    try:
        return 0 <= time.time() - (CACHE / "reclaim.stamp").stat().st_mtime < SCAN_EVERY
    except FileNotFoundError:
        return False


def worker() -> None:
    import fcntl

    CACHE.mkdir(parents=True, exist_ok=True)
    with open(CACHE / "reclaim.lock", "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if scanned_recently():
            return
        (CACHE / "reclaim.stamp").touch()
        with suppress(OSError):
            trim_log()
        try:
            scan()
        except Exception as e:
            log(f"failed: {e!r}")


def dry_run() -> None:
    sys.stdout.reconfigure(errors="backslashreplace")
    now = time.time()
    try:
        items = collect()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as e:
        print(f"a run would delete nothing: {e}")
        return
    print(f"{total(items) / 10**9:.2f} GB in {len(temp_areas())} temporary areas, ceiling {CEILING / 10**9:.2f} GB")
    plan = choose(items, CEILING, now)
    for item in plan:
        print(f"delete  {describe(item)}")
    for item in sorted((i for i in items if i not in plan), key=lambda i: -i.size):
        print(f"keep    {describe(item)}  ({why_kept(item, now) or 'under the ceiling'})")


def hook() -> None:
    try:
        sys.stdin.buffer.read()  # 不讀完就結束，Claude Code 寫入大的 payload 時會遇到 broken pipe。
        if not scanned_recently():
            # 自成一個 session：掃描比 hook 與觸發它的 session 都久，不該隨終端機的 Ctrl-C 或關閉中斷。
            subprocess.Popen(
                [sys.executable, os.path.abspath(__file__), "--worker"],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                cwd="/", start_new_session=True,
            )
    except Exception:
        pass  # 一個清理用的 hook 出錯，不該打斷使用者的工作。


if __name__ == "__main__":
    if sys.argv[1:2] == ["--dry-run"]:
        dry_run()
    elif sys.argv[1:2] == ["--worker"]:
        worker()
    else:
        hook()
