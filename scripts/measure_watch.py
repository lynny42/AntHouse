#!/usr/bin/env python3
"""Measure how accurate `anthouse watch` is, against things whose truth is known.

It builds a small program whose lifetime (or the lifetime of a connection it
opens) is set exactly, runs it the way an agent runs a command, and compares
what the watcher stored with what really ran. Everything happens in a
temporary store and folder; the real audit store is not touched, and no
connection leaves this machine.

    .venv/bin/python scripts/measure_watch.py            # everything
    .venv/bin/python scripts/measure_watch.py --no-windows

This process plays the agent: the watcher follows what it starts.
"""

from __future__ import annotations

import argparse
import json
import os
import select
import shlex
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from anthouse import pipeline  # noqa: E402
from anthouse.oswatch import procfs, watch  # noqa: E402
from anthouse.store import db  # noqa: E402

SESSION = "measure"
HOLD_C = r"""
#include <arpa/inet.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
static void nap(long ms) { struct timespec t = { ms / 1000, (ms % 1000) * 1000000L }; nanosleep(&t, 0); }
/* hold <ms> <marker>            : live for <ms> milliseconds
   hold conn <ip> <port> <ms>    : connect, keep the connection <ms> milliseconds, close */
int main(int argc, char **argv) {
    if (argc >= 5 && !strcmp(argv[1], "conn")) {
        struct sockaddr_in a; memset(&a, 0, sizeof a);
        a.sin_family = AF_INET; a.sin_port = htons(atoi(argv[3])); inet_pton(AF_INET, argv[2], &a.sin_addr);
        int s = socket(AF_INET, SOCK_STREAM, 0);
        /* Closed with a reset, so no finished connection lingers in the kernel's table: hundreds of
           those would slow every reading of that table and make the measurement disturb itself. */
        struct linger now = { 1, 0 }; setsockopt(s, SOL_SOCKET, SO_LINGER, &now, sizeof now);
        if (connect(s, (struct sockaddr *)&a, sizeof a) != 0) return 3;
        nap(atol(argv[4])); close(s); return 0;
    }
    if (argc >= 2) nap(atol(argv[1]));
    return 0;
}
"""


class Server:
    """Listens on many ports. A request for /hold/<ms> is answered after <ms>; anything else is held until closed."""

    def __init__(self, base: int, count: int) -> None:
        self.ports = list(range(base, base + count))
        self.sockets = []
        for port in self.ports:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("0.0.0.0", port))
            sock.listen(16)
            self.sockets.append(sock)
        self.accepted: dict[int, int] = {}
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        while True:
            ready, _, _ = select.select(self.sockets, [], [], 1.0)
            for sock in ready:
                conn, _ = sock.accept()
                port = sock.getsockname()[1]
                self.accepted[port] = self.accepted.get(port, 0) + 1
                threading.Thread(target=self._handle, args=(conn,), daemon=True).start()

    @staticmethod
    def _handle(conn: socket.socket) -> None:
        try:
            conn.settimeout(5)
            data = conn.recv(2048)
            if data.startswith(b"GET /hold/"):
                time.sleep(int(data.split(b"/hold/", 1)[1].split(b" ", 1)[0] or b"0") / 1000)
                conn.sendall(b"HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok")
            else:
                while data:
                    data = conn.recv(2048)
        except (OSError, ValueError):
            pass
        finally:
            conn.close()


class Bench:
    def __init__(self, work: Path, windows: bool, late: float, tick_ms: float = 0) -> None:
        self.work = work
        self.late = late  # seconds between a command ending and its hook writing it down
        snapshots = sorted(Path.home().glob(".claude/shell-snapshots/*.sh"), key=lambda f: f.stat().st_mtime)
        self.snapshot = str(snapshots[-1]) if snapshots else ""
        self.writers: list[threading.Thread] = []
        self.db_path = work / "audit.db"
        self.hold = work / "hold"
        (work / "hold.c").write_text(HOLD_C)
        # The system's own compiler and linker: another toolchain earlier on PATH can fail to link.
        subprocess.run(["cc", "-O2", "-o", str(self.hold), str(work / "hold.c")], check=True,
                       env=dict(os.environ, PATH="/usr/bin:/bin"))
        self.address = self._address()
        self.server = Server(47100, 49)  # 40 for the WSL side, 8 for the Windows side, 1 for the agent itself
        # The agent's own connection (an engine talks to its model the whole time). What it starts is
        # for an instant a copy of it and holds this too; it must never be stored as a command's doing.
        self.own = socket.create_connection((self.address, self.server.ports[-1]))
        self.helper = self._start_bystander()
        self.conn = db.connect(self.db_path)
        me = procfs.read_stat(os.getpid())
        with self.conn:
            db.upsert_session(self.conn, session_id=SESSION, cwd=str(work), home=os.path.expanduser("~"),
                              ts=pipeline.now(), agent=(me.pid, me.start))
        self.log = open(work / "watch.log", "w")
        start = "import sys; from anthouse.cli import main; sys.exit(main())"
        if tick_ms:  # to try another pace than the watcher's own
            start = f"from anthouse.oswatch import watch; watch.TICK = watch.FAST_TICK = {tick_ms / 1000}; " + start
        command = [sys.executable, "-c", start, "watch", "--db", str(self.db_path), "--quiet"]
        command += [] if windows else ["--no-windows"]
        env = dict(os.environ, PYTHONPATH=str(Path(__file__).resolve().parent.parent / "src"))
        self.watcher = subprocess.Popen(command, stdout=self.log, stderr=subprocess.STDOUT, env=env)
        self.lock = threading.Lock()
        self.calls: dict[str, str] = {}
        self._serial = 0
        deadline = time.time() + 30
        while "following session" not in (work / "watch.log").read_text():
            if time.time() > deadline or self.watcher.poll() is not None:
                raise RuntimeError("the watcher did not start: " + (work / "watch.log").read_text()[-400:])
            time.sleep(0.1)
        time.sleep(1.5 if windows else 0.3)  # let the Windows probe take its first look

    @staticmethod
    def _address() -> str:
        """An address of this machine that is not the loopback one (loopback talk is not recorded)."""
        probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            probe.connect(("192.0.2.1", 9))  # no packet is sent: this only asks the kernel for the route
            return probe.getsockname()[0]
        finally:
            probe.close()

    def _start_bystander(self) -> Path:
        """A process that is not the agent's: it detaches, then runs whatever is written to its pipe.

        It stands for the person's own terminal: what it starts must never be recorded.
        """
        fifo = self.work / "bystander.fifo"
        os.mkfifo(fifo)
        code = (
            "import os,subprocess,sys\n"
            "if os.fork(): os._exit(0)\n"
            "os.setsid()\n"
            "if os.fork(): os._exit(0)\n"
            f"f=open({str(fifo)!r})\n"
            "for line in f:\n"
            "    line=line.strip()\n"
            "    if line=='quit': break\n"
            f"    subprocess.Popen(line, shell=True, cwd={str(self.work)!r}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)\n"
        )
        subprocess.run([sys.executable, "-c", code], check=True)  # it carries no mark of the measured session
        self._bystander = open(fifo, "w")
        return fifo

    def bystander(self, command: str) -> None:
        self._bystander.write(command + "\n")
        self._bystander.flush()

    def cpu(self) -> float:
        """Processor seconds the watcher has used so far (the scheduler's own count, not a sampled one)."""
        total = 0
        for task in Path(f"/proc/{self.watcher.pid}/task").iterdir():
            total += int((task / "schedstat").read_text().split()[0])
        return total / 1e9

    def call(self, command: str, *, record: bool = True, ask: bool = False, cwd: Path | None = None,
             bare: bool = False) -> str:
        """Run one command the way the agent does: its own shell, leading its own session.

        Claude Code's shell first reads a saved copy of the person's shell setup and notes the folder it
        ends in, which makes it live some tens of milliseconds whatever the command. That is copied
        here when such a file is found; ``bare`` leaves it out (a shell that lives a millisecond).

        The call is written down the way the hooks do it: afterwards, a moment late (the hook has to
        start first), with how long it ran. ``ask`` also writes it down beforehand, as happens when
        the person is asked for permission first.
        """
        with self.lock:
            self._serial += 1
            call_id = f"call-{self._serial:03d}"
            self.calls[call_id] = command
        payload = {"session_id": SESSION, "call_id": call_id, "tool": "Bash", "cwd": str(cwd or self.work),
                   "input": {"command": command}}
        if ask:
            self._write(pipeline.prepare, payload)
        shell = f"eval {shlex.quote(command)} < /dev/null"
        if self.snapshot and not bare:
            shell = (f"source {shlex.quote(self.snapshot)} 2>/dev/null || true && shopt -u extglob 2>/dev/null || true"
                     f" && {shell} && pwd -P >| {shlex.quote(str(self.work / 'cwd.txt'))}")
        started = time.time()
        # Claude Code marks its shells with the session and its own process; what they start inherits it.
        marked = dict(os.environ, CLAUDE_CODE_SESSION_ID=SESSION, CLAUDE_PID=str(os.getpid()))
        # A new process is first a copy of the agent, open connections included, and only then becomes
        # the shell. An engine written in JavaScript takes a few milliseconds over that; Python would
        # take none, so the wait is put in by hand.
        subprocess.run(["/bin/bash", "-c", shell], start_new_session=True, cwd=cwd or self.work, env=marked,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
                       preexec_fn=lambda: time.sleep(0.003))
        duration = int((time.time() - started) * 1000)
        if record:
            def later() -> None:
                time.sleep(self.late)
                self._write(pipeline.observe, payload | {"duration_ms": duration + int(self.late * 1000)})

            writer = threading.Thread(target=later)
            writer.start()
            self.writers.append(writer)
        return call_id

    def _write(self, step, payload) -> None:
        connection = db.connect(self.db_path)
        try:
            step(connection, payload)
        finally:
            connection.close()

    def together(self, commands: list[str]) -> list[str]:
        ids: list[str | None] = [None] * len(commands)

        def one(index: int) -> None:
            ids[index] = self.call(commands[index])

        threads = [threading.Thread(target=one, args=(i,)) for i in range(len(commands))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        return [i for i in ids if i]

    def finish(self) -> None:
        for writer in self.writers:
            writer.join()
        time.sleep(4.0)  # longer than the watcher waits before it ties a command by time alone
        self.watcher.send_signal(signal.SIGINT)
        self.watcher.wait(timeout=30)
        self.log.close()
        self.bystander("quit")

    def rows(self) -> list[sqlite3.Row]:
        return self.conn.execute(
            "SELECT call_id, source, platform, op, target, target_kind, verdict, verdict_reason, detail "
            "FROM observations ORDER BY id").fetchall()


def where(rows, marker: str) -> list[str | None]:
    """The calls under which an OS-level row mentioning ``marker`` was stored."""
    return [r["call_id"] for r in rows if r["source"] == "os" and marker in r["target"]]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--no-windows", action="store_true")
    parser.add_argument("--keep", action="store_true", help="keep the temporary folder and print where it is")
    parser.add_argument("--runs", type=int, default=60, help="programs per lifetime")
    parser.add_argument("--tick-ms", type=float, default=0, help="try the watcher at another pace than its own")
    parser.add_argument("--rates-only", action="store_true", help="only how much is missed, not where it is put")
    parser.add_argument("--late-ms", type=int, default=200,
                        help="how long after a command ends its hook writes it down (the hook has to start first)")
    args = parser.parse_args()
    windows = not args.no_windows and watch.is_wsl() and watch.windows_python() is not None

    work = Path(tempfile.mkdtemp(prefix="anthouse-measure-"))
    bench = Bench(work, windows, args.late_ms / 1000, args.tick_ms)
    address = bench.address
    # The marker of each test program is put together by the shell, so the command's own text does
    # not show it: rows that only repeat what the command said are (by design) not stored again.
    hold, m = "m=.mark; ./hold", "$m"
    report: dict[str, object] = {"windows_side": windows, "hook writes this late (ms)": args.late_ms,
                                 "shell started the way Claude Code does": bool(bench.snapshot)}
    plan: dict[str, object] = {}
    (work / "a b.mark").write_text("")
    (work / "it's.mark").write_text("")

    used, since = bench.cpu(), time.monotonic()
    time.sleep(3.0)
    report["watcher, share of one core while nothing runs (%)"] = round(
        (bench.cpu() - used) / (time.monotonic() - since) * 100, 1)
    used, since = bench.cpu(), time.monotonic()

    # A. Programs by lifetime ------------------------------------------------------------
    lifetimes = [0, 1, 2, 3, 5, 8, 12, 20, 50]
    plan["lifetime"] = {}
    for ms in lifetimes:
        began = time.time()
        bench.call(f"m=.mark; for i in $(seq 1 {args.runs}); do ./hold {ms} life-{ms}-$i{m}; done")
        plan["lifetime"][ms] = round((time.time() - began) / args.runs * 1000, 2)

    report["watcher, share of one core while programs start non-stop (%)"] = round(
        (bench.cpu() - used) / (time.monotonic() - since) * 100, 1)

    # B. Connections by how long they stay open -------------------------------------------
    holds = [0, 1, 2, 5, 10, 20, 50, 100]
    count = 40
    plan["connection"] = {}
    for ms in holds:
        loop = " ".join(str(p) for p in bench.server.ports[:count])
        plan["connection"][ms] = bench.call(f"for p in {loop}; do ./hold conn {address} $p {ms}; done")

    if args.rates_only:
        bench.finish()
        rows = bench.rows()
        os_rows = [r for r in rows if r["source"] == "os"]
        for ms in lifetimes:
            seen = sum(1 for i in range(1, args.runs + 1) if where(rows, f"life-{ms}-{i}.mark"))
            report[f"programs living {ms} ms"] = f"{seen}/{args.runs}"
        for ms in holds:
            seen = {r["target"] for r in os_rows if r["call_id"] == plan["connection"][ms] and r["target_kind"] == "host"}
            report[f"connections open {ms} ms"] = f"{len(seen)}/{count}"
        report["the watcher's own account"] = (work / "watch.log").read_text().strip().splitlines()[-3:]
        print(json.dumps(report, indent=1, ensure_ascii=False))
        shutil.rmtree(work, ignore_errors=True)
        return 0

    # C. Is each thing stored under the right call? -----------------------------------------
    cases: dict[str, object] = {}
    cases["parallel, different commands"] = bench.together(
        [f"{hold} 250 par-{k}-a{m}; ./hold 250 par-{k}-b{m}" for k in range(4)])
    cases["parallel, the same command"] = bench.together([f"{hold} 250 same{m}"] * 3)
    cases["back to back, the same command"] = [bench.call(f"{hold} 60 again{m}") for _ in range(3)]
    time.sleep(1.0)
    cases["a second apart, the same command"] = []
    for _ in range(3):
        cases["a second apart, the same command"].append(bench.call(f"{hold} 60 paced{m}"))
        time.sleep(1.0)
    cases["a short command inside a longer one, in parallel"] = bench.together(
        [f"{hold} 250 inner{m}", f"{hold} 250 inner{m}; ./hold 50 outer{m}"])
    cases["asked first, then run"] = bench.call(f"{hold} 120 asked{m}", ask=True)
    cases["detached"] = bench.call(
        f"m=.mark; (./hold 500 det-subshell{m} &); nohup ./hold 500 det-nohup{m} >/dev/null 2>&1 & "
        f"setsid ./hold 500 det-setsid{m} & (./hold 30 det-short{m} &); ./hold 40 det-front{m}")
    cases["started after the call returned"] = bench.call(f"m=.mark; (sleep 0.7; ./hold 200 late{m}) >/dev/null 2>&1 &")
    time.sleep(1.2)
    (work / "lvl2.py").write_text("import subprocess\nsubprocess.run(['./hold', '120', 'deep.mark'])\n")
    (work / "lvl1.sh").write_text("#!/bin/sh\nsh -c 'python3 lvl2.py'\n")
    cases["four levels down"] = bench.call("bash lvl1.sh")
    cases["through env, nice and exec"] = bench.call(
        f"m=.mark; env X=1 nice ./hold 120 chain-env{m}; sh -c \"exec ./hold 120 chain-exec{m}\"")
    cases["quotes and variables"] = bench.call(f"M=quoted.mark; ./hold 120 \"$M\"; ./hold 120 'it'\"'\"\"s.ma\"rk")
    cases["a file name with a space"] = bench.call(f"m=.mark; ./hold 120 \"a b{m}\"")
    cases["detached, with its environment wiped (can be missed)"] = bench.call(
        f"m=.mark; env -i setsid ./hold 300 wiped{m} & ./hold 40 wiped-front{m}")
    cases["a shell that lives a millisecond"] = bench.call(
        f"m=.mark; (sleep 0.7; ./hold 200 quick{m}) >/dev/null 2>&1 &", bare=True)
    time.sleep(1.2)
    cases["a very long command"] = bench.call(f"{hold} 120 long{m}; : " + "x" * 6000)
    cases["a secret in the command"] = bench.call(f"m=.mark; API_KEY=supersecretvalue123 ./hold 120 secret{m}")
    cases["said in the command itself"] = bench.call("./hold 120 plain.mark")
    cases["never recorded"] = bench.call(f"{hold} 120 orphan{m}", record=False)
    bench.bystander("./hold 400 bystander.mark")
    cases["while someone else runs things"] = bench.call(f"{hold} 300 mine{m}")
    # Something the agent starts that is no command of its own (an engine runs git and the like itself).
    own = subprocess.Popen(["./hold", "400", "engine.mark"], cwd=work)
    cases["while the agent itself runs a program"] = bench.call(f"{hold} 200 beside{m}")
    own.wait()

    # D. The Windows side -------------------------------------------------------------------
    if windows:
        cmd = "/mnt/c/Windows/System32/cmd.exe"
        names = ["hostname", "whoami", "chcp", "where cmd", "doskey /?", "mode con", "ipconfig"]
        plan["windows_programs"] = [
            bench.call(f"cd /mnt/c && {cmd} /c '" + " & ".join(names) + "'") for _ in range(10)]
        plan["windows_connection"] = {}
        for ms in (0, 20, 100, 300):
            urls = " & ".join(f"curl.exe -s -o nul -m 5 http://{address}:{p}/hold/{ms}" for p in bench.server.ports[40:48])
            plan["windows_connection"][ms] = bench.call(f"cd /mnt/c && {cmd} /c '{urls}'")
        cases["windows, two calls at once"] = bench.together([
            f"cd /mnt/c && {cmd} /c 'ping -n 2 127.0.0.1 >nul & hostname'",
            f"cd /mnt/c && {cmd} /c 'ping -n 2 127.0.0.1 >nul & whoami'",
        ])
        bench.bystander(f"cd /mnt/c && {cmd} /c 'ping -n 2 127.0.0.1 >nul & chcp'")
        cases["windows, while someone else runs things"] = bench.call(
            f"cd /mnt/c && {cmd} /c 'ping -n 2 127.0.0.1 >nul & hostname'")

    bench.finish()
    rows = bench.rows()
    os_rows = [r for r in rows if r["source"] == "os"]

    lifetime = {}
    for ms in lifetimes:
        seen = sum(1 for i in range(1, args.runs + 1) if where(rows, f"life-{ms}-{i}.mark"))
        lifetime[f"{ms} ms"] = {"seen": seen, "of": args.runs, "loop ms per program": plan["lifetime"][ms]}
    report["programs by lifetime"] = lifetime

    connection = {}
    for ms in holds:
        call_id = plan["connection"][ms]
        seen = {r["target"] for r in os_rows if r["call_id"] == call_id and r["target_kind"] == "host"}
        connection[f"{ms} ms"] = {"seen": len(seen), "of": count}
    report["connections by time open"] = connection

    def placed(marker: str, expected: str | None) -> str:
        found = where(rows, marker)
        if not found:
            return "MISSED"
        return "ok" if found == [expected] else f"WRONG {found}"

    attribution = {}
    ids = cases["parallel, different commands"]
    attribution["parallel, different commands"] = [
        placed(f"par-{k}-{part}.mark", ids[k]) for k in range(4) for part in "ab"]
    for label, marker in (("parallel, the same command", "same.mark"), ("back to back, the same command", "again.mark"),
                          ("a second apart, the same command", "paced.mark")):
        attribution[f"{label} (rows per call, want 1 each)"] = [
            sum(1 for r in os_rows if r["call_id"] == i and marker in r["target"]) for i in cases[label]]
    short, longer = cases["a short command inside a longer one, in parallel"]
    attribution["a short command inside a longer one, in parallel"] = {
        "outer under the longer": placed("outer.mark", longer),
        "inner rows per call (want 1 each)": [
            sum(1 for r in os_rows if r["call_id"] == i and "inner.mark" in r["target"]) for i in (short, longer)]}
    attribution["detached"] = {m: placed(f"det-{m}.mark", cases["detached"])
                               for m in ("subshell", "nohup", "setsid", "short", "front")}
    for label, marker in (("asked first, then run", "asked.mark"),
                          ("started after the call returned", "late.mark"), ("four levels down", "deep.mark"),
                          ("a very long command", "long.mark"), ("a secret in the command", "secret.mark"),
                          ("a file name with a space", "a b.mark"),
                          ("detached, with its environment wiped (can be missed)", "wiped.mark"),
                          ("while someone else runs things", "mine.mark"),
                          ("while the agent itself runs a program", "beside.mark")):
        attribution[label] = placed(marker, cases[label])
    attribution["through env, nice and exec"] = {
        m: placed(f"chain-{m}.mark", cases["through env, nice and exec"]) for m in ("env", "exec")}
    attribution["quotes and variables"] = {
        m: placed(m, cases["quotes and variables"]) for m in ("quoted.mark", "it's.mark")}
    # No shell of the engine's lives this short; here only the session mark is left to go by.
    found = where(rows, "quick.mark")
    attribution["a shell that lives a millisecond (want: seen, under its call or under none)"] = (
        "MISSED" if not found else "ok, under its call" if found == [cases["a shell that lives a millisecond"]]
        else "ok, under no call" if found == [None] else f"WRONG {found}")
    attribution["never recorded (want: stored with no call)"] = placed("orphan.mark", None)
    attribution["a program the agent started itself, not through a command (by design: not stored)"] = (
        "ok" if not where(rows, "engine.mark") else "STORED")
    attribution["someone else's program (want: not stored)"] = "ok" if not where(rows, "bystander.mark") else "STORED"
    attribution["said in the command itself (want: not stored again)"] = (
        "ok" if not where(rows, "plain.mark") else "STORED AGAIN")
    leaked = [r["call_id"] for r in rows if "supersecretvalue123" in (r["detail"] + r["target"])]
    attribution["the secret is masked in what was stored"] = "ok" if not leaked else f"LEAKED {leaked}"
    told = {f"{address}:{p}" for p in bench.server.ports[:48]}
    attribution["connections nobody's command made (want: none; the agent's own is one such)"] = sorted(
        {r["target"] for r in os_rows if r["target_kind"] == "host" and r["target"] not in told}) or "none"
    attribution["an address read as a file"] = sorted(
        {r["target"] for r in rows if r["target_kind"] == "path" and address in r["target"]}) or "none"
    report["placed under the right call"] = attribution

    if windows:
        programs = {}
        for exe in ("hostname.exe", "whoami.exe", "chcp.com", "where.exe", "doskey.exe", "mode.com", "ipconfig.exe"):
            programs[exe] = sum(1 for c in plan["windows_programs"]
                                if any(r["call_id"] == c and r["target"] == exe and r["platform"] == "windows"
                                       for r in os_rows))
        report["windows programs (calls seen, of 10)"] = programs
        report["windows connections by time open (of 8)"] = {
            f"{ms} ms": len({r["target"] for r in os_rows if r["call_id"] == c and r["target_kind"] == "host"
                             and r["platform"] == "windows"})
            for ms, c in plan["windows_connection"].items()}
        first, second = cases["windows, two calls at once"]
        def has(call_id, exe):
            return any(r["call_id"] == call_id and r["target"] == exe for r in os_rows)
        report["windows, two calls at once"] = {
            "hostname under its own call": has(first, "hostname.exe"), "whoami under its own call": has(second, "whoami.exe"),
            "hostname under the other": has(second, "hostname.exe"), "whoami under the other": has(first, "whoami.exe")}
        mine = cases["windows, while someone else runs things"]
        report["windows, someone else's program"] = {
            "mine stored": has(mine, "hostname.exe"),
            "theirs stored anywhere": any(r["target"] == "chcp.com" and r["call_id"] not in plan["windows_programs"]
                                          for r in os_rows)}

    # Rows that correspond to nothing that was run: every OS-level row should be explainable.
    known = ("hold", ".mark", "seq", "sleep", "nohup", "setsid", "sh", "bash", "python3", "env", "nice", "lvl",
             address, "cmd.exe", "curl.exe", "ping.exe", "hostname.exe", "whoami.exe", "chcp.com", "where.exe",
             "doskey.exe", "mode.com", "ipconfig.exe")
    report["rows that match nothing that was run"] = sorted(
        {f"{r['platform']} {r['op']} {r['target']}" for r in os_rows if not any(k in r["target"] for k in known)})
    report["rows stored"] = {"os": len(os_rows), "hook": len(rows) - len(os_rows)}
    report["the watcher's own account"] = (work / "watch.log").read_text().strip().splitlines()[-3:]

    print(json.dumps(report, indent=2, ensure_ascii=False))
    if args.keep:
        print(f"kept: {work}", file=sys.stderr)
    else:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
