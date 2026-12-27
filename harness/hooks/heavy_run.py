"""由 heavy_front.sh 執行：等到一個 slot，在裡面跑真指令，超過時間就結束它。

  heavy_run.py <slot 資料夾> <指令名> <LC_CTYPE> <真指令> [參數...]

分成兩個行程。client 留在呼叫者的 process group，啟動真指令並交回 exit code。supervisor 自成一個 session，
中斷 Bash 呼叫的訊號殺不到它；client 或入口一死，它就結束整棵行程樹。
兩者共用同一個 flock，所以其中一個被殺時 slot 仍被占著，直到另一個也結束。
fd 8 是入口的 pipe：寫了 `started`，入口就不會再跑一次真指令。
"""

import fcntl
import os
import re
import select
import signal
import socket
import subprocess
import sys
import time
from contextlib import suppress
from pathlib import Path

SLOTS = 2
LIMIT = 600
LIMIT_VARIABLE = "OSYUU_HEAVY_TIMEOUT"
LIMIT_EXIT = 124
GRACE = 5
BLIND = 1
FRONT = 8
# `timeout`、`alarm`、停止 Bash 呼叫、關掉終端機時會收到的訊號。
ENDINGS = (signal.SIGHUP, signal.SIGINT, signal.SIGALRM, signal.SIGTERM)


def say(text: str) -> None:
    """占著佇列位置或 slot 時也會呼叫，所以不能停在寫入：fd 2 收不下就不說。

    只有 512 bytes（macOS 的 PIPE_BUF）以內的寫入，才保證可寫的 pipe 收得下。"""
    with suppress(OSError):
        if select.select([], [2], [], 0)[1]:
            os.write(2, f"osyuu-harness: {text}".encode(errors="surrogateescape")[:511] + b"\n")


def say_no_result(text: str) -> None:
    """agent 用 `grep "error:"` 看 build log，沒有這個開頭，被結束的呼叫看起來就像沒出錯。其他訊息不能帶這個字。

    少了這行會誤判結果，所以會等到有人讀；呼叫前要先 `Call.release()`。"""
    with suppress(OSError):
        os.write(2, f"error: osyuu-harness: {text}\n".encode(errors="surrogateescape"))


def time_limit() -> int:
    raw = os.environ.get(LIMIT_VARIABLE)
    if raw is None:
        return LIMIT
    if re.fullmatch(r"[1-9][0-9]{0,8}", raw):
        return int(raw)
    say(f"{LIMIT_VARIABLE}={raw!r:.40} is not a whole number of seconds above 0; using {LIMIT}.")
    return LIMIT


def watch_front() -> select.poll:
    poll = select.poll()
    poll.register(FRONT, select.POLLHUP)
    return poll


class Call:
    """這次呼叫走到哪裡。排過隊的呼叫被外面結束時，看起來跟 build 卡住一樣，所以要說出 build 跑了沒有。"""

    def __init__(self, name: str) -> None:
        self.name = name
        self.held: list[int] = []
        self.queued = self.waited = 0.0
        self.started: float | None = None
        self.over = False

    def queue(self) -> None:
        self.queued = time.monotonic()
        for sig in ENDINGS:
            if signal.getsignal(sig) is not signal.SIG_IGN:
                signal.signal(sig, self.ended)

    def release(self) -> None:
        for fd in self.held:
            with suppress(OSError):
                os.close(fd)

    def ended(self, sig: int = 0, _frame: object = None) -> None:
        if self.over:
            return
        self.over = True
        # 先放手再說話：沒人讀 stderr 時寫入會停住，不能因此占著 slot 或拖住 supervisor。
        self.release()
        now = time.monotonic()
        if self.started is None:
            say_no_result(
                f"NEVER STARTED, not a hang or a test failure: {self.name} waited {now - self.queued:.0f} s for a slot, and the "
                "call was ended from outside before it got one. A timeout set around the call counts the wait, so run it "
                "again without one; the time limit that starts with the slot is enough."
            )
        else:
            say_no_result(
                f"ENDED FROM OUTSIDE, so there is no result: {self.name} waited {self.waited:.0f} s for a slot and ran "
                f"{now - self.started:.0f} s, then the call was ended. A timeout set around the call counts the wait; "
                "without one, the time limit starts with the slot."
            )
        os._exit(128 + sig if sig else 1)


def join_queue(folder: Path) -> tuple[int, int]:
    """佇列是一個空檔案，每個呼叫鎖住「自己來排隊的時刻」那個 byte。行程一死，核心就放掉它的鎖，所以不留下任何東西。"""
    queue = os.open(folder / "queue", os.O_RDWR | os.O_CREAT, 0o600)
    while True:
        place = time.monotonic_ns()
        # 排第一的行程鎖著它前面的全部，太晚登記的時刻會失敗，要換一個新的。
        with suppress(BlockingIOError):
            fcntl.lockf(queue, fcntl.LOCK_EX | fcntl.LOCK_NB, 1, place)
            return queue, place


def is_first(queue: int, place: int) -> bool:
    try:
        fcntl.lockf(queue, fcntl.LOCK_SH | fcntl.LOCK_NB, place)
    except BlockingIOError:
        return False
    return True


def take_slot(folder: Path, call: Call) -> tuple[int, str]:
    folder.mkdir(parents=True, exist_ok=True)
    files = [os.open(folder / str(n), os.O_RDWR | os.O_CREAT, 0o600) for n in range(1, SLOTS + 1)]
    queue, place = join_queue(folder)
    call.held += [queue, *files]
    front = watch_front()
    while True:
        for n, fd in enumerate(files if is_first(queue, place) else [], 1):
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                continue
            holder = f"{n} {os.getpid()} {time.time_ns()}"
            os.ftruncate(fd, 0)
            os.pwrite(fd, f"{holder}\n".encode(), 0)
            os.close(queue)
            if call.queued:
                call.waited = time.monotonic() - call.queued
                say(f"got a slot after {call.waited:.0f} s; {call.name} starts now.")
            return fd, holder
        if not call.queued:
            call.queue()
            say(
                f"waiting for a slot: only {SLOTS} heavy commands run at a time on this machine, first come, first served. "
                f"{call.name} has not started yet and starts by itself when its turn comes. Do not run it again. A timeout "
                "set around this call counts the wait too."
            )
        if front.poll(500):
            call.ended()


# --- supervisor ---


def processes() -> dict[int, tuple[int, int, bytes]] | None:
    """pid -> (ppid, pgid, 開始時間)，不含已結束、只等著被回收的行程。問不到就回傳 None，跟「都結束了」是兩回事。"""
    cmd = ["ps", "-axo", "pid=,ppid=,pgid=,stat=,lstart="]
    try:
        out = subprocess.run(cmd, stdin=subprocess.DEVNULL, capture_output=True, timeout=2, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    rows = [line.split(None, 4) for line in out.splitlines()]
    if not rows:
        return None
    return {int(r[0]): (int(r[1]), int(r[2]), r[4]) for r in rows if not r[3].startswith(b"Z")}


def tree(table: dict, root: int, known: dict[int, bytes]) -> dict[int, bytes]:
    """root 的後代，加上由其中任何一個帶頭的 process group。

    `known` 是前幾輪找到的：父行程先死的話，孩子改掛到 launchd 底下，單看 ppid 就找不回來。"""
    found = {root} | {pid for pid, started in known.items() if pid in table and table[pid][2] == started}
    while True:
        leaders = found | known.keys()
        more = {pid for pid, (parent, group, _) in table.items() if parent in found or group in leaders} - found
        if not more:
            return {pid: table[pid][2] for pid in found if pid in table}
        found |= more


def end_tree(root: int) -> bool:
    """回傳有沒有對還在跑的 root 送出過訊號；False 表示它是自己結束的。"""
    known: dict[int, bytes] = {}
    hit = False
    for sig in (signal.SIGTERM, signal.SIGKILL):
        begin, sent = time.monotonic(), set()
        while time.monotonic() < begin + GRACE:
            table = processes()
            if table is not None:
                alive = tree(table, root, known)
                if not alive:
                    return hit
                known |= alive
                targets = alive.keys() - sent
            else:
                # 先重試再動手：root 一死，自成 group 的後代就再也找不回來。
                targets = {root} - sent if time.monotonic() >= begin + BLIND else set()
                if targets:
                    # 編號等於 root 的 group 只可能是它自己的；有終端機時沒有這個 group，不會打到呼叫者。
                    with suppress(OSError):
                        os.killpg(root, sig)
            for pid in targets:
                with suppress(OSError):
                    os.kill(pid, sig)
                    hit |= pid == root
            sent |= targets
            time.sleep(0.1)
    return hit


def supervise(client: socket.socket, client_pid: int, slot: int, limit: int) -> None:
    """送出 `R` 之後就可能有指令。從那時起，只有 client 回報指令自己結束（`.`），才能不結束行程樹就離開，出現例外也一樣。"""
    os.setsid()
    for sig in ENDINGS:
        signal.signal(sig, signal.SIG_IGN)
    # 留著呼叫者的 stdout，接在後面的 `| tail` 就等不到 EOF。
    null = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(null, fd)
    os.chdir("/")
    deadline, heard, expired, stop_client = time.monotonic() + limit, b"", False, True
    poll = watch_front()
    poll.register(client, select.POLLIN)
    client.send(b"R")
    with suppress(BaseException):
        while True:
            left = max(deadline - time.monotonic(), 0)
            ready = dict(poll.poll(min(left, 60) * 1000))
            if client.fileno() in ready:
                data = client.recv(64)
                heard += data
                if not data or heard.endswith(b"."):
                    # EOF：client 正在帶著自己的 exit code 結束，再送訊號會改掉它，入口就不會改跑真指令。
                    stop_client = False
                    break
            elif FRONT in ready:
                break
            elif not left:
                expired, stop_client = True, not heard
                break
    if stop_client:
        # 訊號可能只打到入口（例如 `alarm`），client 等著真指令，不會知道。
        with suppress(BaseException):
            if os.getppid() == client_pid:
                os.kill(client_pid, signal.SIGTERM)
        # 還沒有 pid 不表示沒有指令：剛 fork 的子行程也握著 socket，等到它回報或 EOF 才知道。
        # 過了時限才回報的子行程，會因為這一端已關閉而死在 exec 之前。
        with suppress(BaseException):
            if not heard:
                client.settimeout(GRACE)
                heard = client.recv(64)
    if heard and not heard.endswith(b"."):
        root = int(heard.split()[0])
        try:
            hit = end_tree(root)
        except BaseException:
            hit = True
            for kill in (os.killpg, os.kill):
                with suppress(OSError):
                    kill(root, signal.SIGKILL)
        if hit and expired:
            with suppress(OSError):
                client.send(b"X")
    os.ftruncate(slot, 0)


# --- client ---


def run(folder: Path, name: str, lc_ctype: str, command: list[str]) -> int:
    limit, call, client_pid = time_limit(), Call(name), os.getpid()
    try:
        slot, holder = take_slot(folder, call)
        ours, theirs = socket.socketpair()
        call.held.append(ours.fileno())
        pid = os.fork()
    except OSError as e:
        say(f"cannot use the slots in {folder}: {e.strerror}")
        return 1
    if pid == 0:
        try:
            ours.close()
            supervise(theirs, client_pid, slot, limit)
        finally:
            os._exit(0)
    theirs.close()
    # 在它準備好之前，打到整個 process group 的訊號也會殺死它，指令就沒人管。
    if not ours.recv(1):
        say("the process that watches the command did not start")
        return 1

    env = {**os.environ, "OSYUU_HEAVY_HOLDER": holder}
    # Python 在 C locale 下會自己改掉 LC_CTYPE。
    env.pop("LC_CTYPE", None)
    if lc_ctype:
        env["LC_CTYPE"] = lc_ctype
    # 自成一個 process group，父行程先死的後代才找得回來。終端機只讓前景的 group 讀，所以有終端機時不分。
    own_group = not os.isatty(0)

    def announce() -> None:
        if own_group:
            os.setpgid(0, 0)
        ours.send(b"%d\n" % os.getpid())

    if signal.getsignal(signal.SIGINT) is signal.default_int_handler:
        signal.signal(signal.SIGINT, signal.SIG_DFL)
    call.started = time.monotonic()
    os.write(FRONT, b"started")
    try:
        # close_fds=False：`<(...)` 之類由呼叫者開的 fd 要傳下去。這裡自己開的 fd 都不會被繼承。
        process = subprocess.Popen(command, env=env, close_fds=False, preexec_fn=announce)
    except OSError as e:
        os.write(FRONT, b" failed")
        say(f"could not start {command[0]}: {e.strerror}")
        return 1
    code = process.wait()
    call.over = True
    with suppress(OSError):
        ours.send(b".")
    # 等 supervisor 收完才返回：返回時逾時的行程都已結束，slot 也空了。
    verdict = b""
    with suppress(OSError):
        while data := ours.recv(1):
            verdict += data
    if verdict:
        call.release()
        say_no_result(
            f"TIME LIMIT, not a test failure: {name} was still running {limit} s after it got a slot, so it and the "
            f"processes it started were ended. For a longer limit on one call, set the seconds: "
            f"{LIMIT_VARIABLE}=1800 {name} ..."
        )
        return LIMIT_EXIT
    return code if code >= 0 else 128 - code


if __name__ == "__main__":
    os.set_inheritable(FRONT, False)
    sys.exit(run(Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4:]))
