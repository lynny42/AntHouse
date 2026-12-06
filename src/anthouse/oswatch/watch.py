"""The watcher: follows what the agent's processes do and writes it to the audit store.

It runs as an ordinary user and only reads: the process table and the list of
TCP connections, here and (when the machine is Windows with WSL) on the
Windows side through a small probe. It never touches the processes it follows.
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterable
from datetime import datetime
from pathlib import Path
from typing import Any

from ..store import db
from . import procfs, rules
from .record import Recorder
from .track import Key, Tracker

TICK = 0.004  # seconds between asking "has anything been started?" (one small read) while no command runs
FAST_TICK = 0.001  # the same while a followed command is starting programs: short-lived ones matter then
FAST_FOR = 1.0  # seconds the fast pace is kept after the last program was started
SCAN_GAP = 0.002  # the least time between two readings of the whole process table
LOOK_EVERY = 0.004  # seconds between looks at the processes being followed; new ones are looked at every tick
FULL_EVERY = 0.1  # seconds between full snapshots even when nothing was started
FLUSH_EVERY = 0.3
SOCKET_EAGER = 0.5  # seconds a new socket is checked at every look; after that only at full snapshots


def is_wsl() -> bool:
    try:
        return "microsoft" in Path("/proc/sys/kernel/osrelease").read_text(encoding="ascii").lower()
    except OSError:
        return False


def windows_python(environ: dict[str, str] | None = None) -> str | None:
    """The Windows Python to run the probe with, or None when there is none to be found."""
    environ = dict(os.environ) if environ is None else environ
    chosen = environ.get("ANTHOUSE_WINDOWS_PYTHON")
    if chosen:
        return chosen
    for name in ("py.exe", "python.exe", "python3.exe"):
        for folder in (environ.get("PATH") or "").split(os.pathsep):
            # The copy under WindowsApps is a stub that opens the Store when Python is not installed.
            if folder and "WindowsApps" not in folder and (found := shutil.which(name, path=folder)):
                return found
    fallback = "/mnt/c/Windows/py.exe"
    return fallback if os.path.exists(fallback) else None


class WindowsProbe:
    """Runs the Windows-side probe and hands over what it reports, on this side's clock."""

    def __init__(self, python: str) -> None:
        script = subprocess.run(
            ["wslpath", "-w", str(Path(__file__).with_name("winprobe.py"))],
            capture_output=True, text=True, timeout=10, check=True,
        ).stdout.strip()
        # Fixed arguments and no shell: nothing observed ever reaches a command line.
        self.process = subprocess.Popen(
            [python, script], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd="/mnt/c" if os.path.isdir("/mnt/c") else None,
        )
        self.events: queue.Queue[dict[str, Any]] = queue.Queue()
        self.offset: float | None = None  # this clock minus the Windows clock
        self.ready = False
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        assert self.process.stdout is not None
        for line in self.process.stdout:
            try:
                event = json.loads(line)
                sent = float(event["now"])
            except (ValueError, KeyError, TypeError):
                continue
            if not isinstance(event, dict):
                continue
            # The two clocks can differ. A line cannot arrive before it was sent,
            # so the smallest difference seen is the best estimate of the offset.
            gap = time.time() - sent
            self.offset = gap if self.offset is None else min(self.offset, gap)
            if event.get("t") == "hello":
                self.ready = True
            if "started" in event:
                try:
                    event["started"] = float(event["started"]) + self.offset
                except (TypeError, ValueError):
                    continue  # not a line the probe writes
            self.events.put(event)

    def drain(self) -> list[dict[str, Any]]:
        out = []
        while True:
            try:
                out.append(self.events.get_nowait())
            except queue.Empty:
                return out

    def close(self) -> None:
        try:
            if self.process.stdin is not None:
                self.process.stdin.close()  # the probe stops when its input closes
            self.process.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            self.process.kill()


def _own_command() -> str:
    """The file this command was started from, or '' when it was not started from a file."""
    first = sys.argv[0] if sys.argv else ""
    return os.path.realpath(first) if first and os.path.isfile(first) else ""


def is_own_hook(argv: tuple[str, ...], exe: str, own: str | None = None, python: str | None = None) -> bool:
    """Whether a process the agent started is this tool's own hook, which is not the agent's doing.

    Only a word that names the very file this command runs from counts. A word
    that is not a path (``-c``, a program name) never does, however it resolves.

    A process can call itself anything (``exec -a``), so the name alone is not
    believed: the program that is really running has to be the interpreter this
    command runs on. ``exe`` is empty only for a process that is already gone.
    """
    own = _own_command() if own is None else own
    if not own or not any("/" in word and os.path.realpath(word) == own for word in argv[:2]):
        return False
    python = os.path.realpath(sys.executable) if python is None else python
    return not exe or os.path.realpath(exe) == python


def agents(conn) -> dict[Key, str]:
    return {
        (row["agent_pid"], row["agent_start"]): row["session_id"]
        for row in conn.execute(
            "SELECT session_id, agent_pid, agent_start FROM sessions "
            "WHERE source = 'hook' AND agent_pid IS NOT NULL AND agent_start IS NOT NULL"
        )
    }


def printable(text: str) -> str:
    """Text safe to show in a terminal: what is printed here was chosen by the programs being
    watched, and control characters in it could redraw or rewrite the screen."""
    return "".join(ch if ch.isprintable() else "?" for ch in text)


def _line(platform: str, item: rules.Item) -> str:
    stamp = datetime.now().strftime("%H:%M:%S")
    detail = f"   ({item.detail})" if item.detail else ""
    return printable(f"{stamp}  {platform:<7} {item.op:<7} {item.target}{detail}")


class AgentSockets:
    """The sockets that are the agents' own, by inode number.

    A process an agent starts is, for an instant, a copy of the agent and holds
    copies of all its open sockets; they are gone once it becomes its own
    program. A look that falls in that instant would put the agent's own
    connections (to its model's API, say) down as the command's. So what an
    agent was seen holding is remembered for a while and never counted for
    anything it started.
    """

    KEEP = 30.0  # seconds; the kernel does not hand a socket's number out again this soon
    EVERY = 0.05

    def __init__(self, read: Callable[[int], set[int]] = procfs.socket_inodes) -> None:
        self._read = read
        self._seen: dict[int, float] = {}
        self._next = 0.0

    def note(self, pids: Iterable[int], clock: float, *, now: bool = False) -> None:
        """Read what the agents hold, at most every ``EVERY`` seconds unless ``now``."""
        if not now and clock < self._next:
            return
        self._next = clock + self.EVERY
        for pid in pids:
            for inode in self._read(pid):
                self._seen[inode] = clock
        if len(self._seen) > 4096:
            self._seen = {inode: seen for inode, seen in self._seen.items() if clock - seen < self.KEEP}

    def __contains__(self, inode: int) -> bool:
        return inode in self._seen


def run(
    db_path: Path,
    *,
    seconds: float = 0,
    windows: bool = True,
    say: Callable[[str], None] | None = None,
    quiet: bool = False,
) -> dict[str, int]:
    """Watch until interrupted (or for ``seconds``). Returns counts of what was seen and stored."""
    if say is None:
        def say(text: str) -> None:
            print(text, flush=True)  # someone may be reading this through a pipe

    conn = db.connect(db_path)
    # Waiting for the disk on every write would stop the looking for that long. With the
    # write-ahead log this setting cannot corrupt the store; a power cut can lose the last rows.
    conn.execute("PRAGMA synchronous = NORMAL")
    tracker = Tracker(
        reader=procfs, boot=procfs.boot_time(), hz=procfs.ticks_per_second(),
        own_pid=os.getpid(), ignore=is_own_hook,
    )
    recorder = Recorder(conn, home=os.path.expanduser("~"))
    probe = None
    if windows and is_wsl():
        python = windows_python()
        if python is None:
            say("Windows side: no Windows Python found (set ANTHOUSE_WINDOWS_PYTHON); watching the WSL side only.")
        else:
            try:
                probe = WindowsProbe(python)
            except (OSError, subprocess.SubprocessError):
                say("Windows side: the probe could not be started; watching the WSL side only.")
    say(f"anthouse watch: writing to {db_path}")
    say("Sampling as an ordinary user: a program that starts and ends within a few "
        "milliseconds can be missed. Press Ctrl+C to stop.")

    def show(platform: str, items: list[rules.Item]) -> None:
        if not quiet:
            for item in items:
                say(_line(platform, item))

    sockets: dict[int, dict[int, float]] = {}  # pid -> socket inode -> when first seen (-1: settled)
    own_sockets = AgentSockets()
    followed_agents: dict[Key, str] = {}
    last_pid, started_something, fast_until = -2, False, 0.0
    next_scan, next_full, next_look, next_flush, next_agents = 0.0, 0.0, 0.0, 0.0, 0.0
    deadline = time.monotonic() + seconds if seconds else None
    announced: set[str] = set()
    pace = {"looks": 0, "longest gap ms": 0, "gaps over 20 ms": 0}
    previous = None
    try:
        while deadline is None or time.monotonic() < deadline:
            now, clock = time.time(), time.monotonic()
            if previous is not None:
                # How long nothing was looked at: a program living shorter than this could be missed.
                gap = (clock - previous) * 1000
                pace["longest gap ms"] = max(pace["longest gap ms"], round(gap))
                pace["gaps over 20 ms"] += gap > 20
            previous = clock
            pace["looks"] += 1
            if clock >= next_agents:
                next_agents = clock + 1.0
                followed_agents = agents(conn)
                tracker.boot = procfs.boot_time()  # the wall clock can be set while this runs
            newest = procfs.last_pid()
            if newest != last_pid:
                started_something = True
                if tracker.busy():
                    fast_until = clock + FAST_FOR
            # A burst of new processes is read at most once per SCAN_GAP, so it cannot take a whole core.
            full = (started_something and clock >= next_scan) or clock >= next_full
            seen = []
            if full:
                last_pid, started_something = newest, False
                next_scan, next_full = clock + SCAN_GAP, clock + FULL_EVERY
                # Before the table: what an agent holds now is what a child started this instant has copies of.
                own_sockets.note((key[0] for key in followed_agents), clock)
                table = procfs.scan()
                fresh, ended = tracker.update(table, followed_agents)
                seen.extend(fresh)
                for root in ended:
                    recorder.ended(root, now)
                if fresh:
                    fast_until = clock + FAST_FOR
                for key, session_id in followed_agents.items():
                    if session_id not in announced and key[0] in table and table[key[0]].start == key[1]:
                        announced.add(session_id)
                        say(printable(f"following session {session_id[:8]} (agent process {key[0]})"))
            everyone = full or clock >= next_look
            if everyone:
                next_look = clock + LOOK_EVERY
            seen.extend(tracker.refresh(everything=full))
            for program in seen:
                show(rules.LINUX if rules.windows_program(program.argv) is None else rules.WINDOWS,
                     recorder.program(program, now))

            remotes = None
            alive = set()
            for pid, root in tracker.followed(young=not everyone):
                alive.add(pid)
                known = sockets.setdefault(pid, {})
                for inode in procfs.socket_inodes(pid):
                    first = known.setdefault(inode, clock)
                    if first < 0 or not (full or clock - first < SOCKET_EAGER):
                        continue
                    if remotes is None:
                        own_sockets.note((key[0] for key in followed_agents), clock, now=True)
                        remotes = procfs.tcp_remotes()
                    if inode in own_sockets:
                        known[inode] = -1  # the agent's own, held for the instant this process was its copy
                    elif inode in remotes:
                        known[inode] = -1
                        host, port = remotes[inode]
                        if not procfs.is_local(host):
                            item = recorder.connection(root, pid, host, port, now)
                            show(rules.LINUX, [item] if item else [])
            if everyone:
                for pid in [p for p in sockets if p not in alive]:
                    del sockets[pid]
                if probe is not None:
                    for event in probe.drain():
                        try:
                            show(rules.WINDOWS, recorder.windows(event, now))
                        except (KeyError, TypeError, ValueError):
                            continue  # a line that is not what the probe writes
            if clock >= next_flush:
                next_flush = clock + FLUSH_EVERY
                try:
                    recorder.flush(now)
                except (sqlite3.Error, ValueError):
                    pace["failed writes"] = pace.get("failed writes", 0) + 1  # one bad row must not end the watch
            time.sleep(FAST_TICK if clock < fast_until else TICK)
    except KeyboardInterrupt:
        pass
    finally:
        if probe is not None:
            probe.close()
        recorder.finish(time.time())
        conn.close()
    return recorder.stats | pace
