"""What a program seen at OS level means, and how it is judged.

Two kinds of thing are seen: a program that was started (with its arguments),
and a network connection a followed process holds. Both become ordinary
observation rows, marked ``source = 'os'``.
"""

from __future__ import annotations

import ipaddress
import os
import posixpath
import shlex
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass

from .. import compare, redact, static

LINUX = "linux"
WINDOWS = "windows"
DETAIL_CHARS = 300

# Programs whose being started is worth holding against the explanation:
# they reach the network or raise their rights.
NOTABLE_PROGRAMS = frozenset(static._NETWORK) | {"sudo", "su", "doas", "pkexec"}
# Started by Windows itself for every console program; says nothing about the agent.
WINDOWS_NOISE = frozenset({"conhost.exe"})


@dataclass(frozen=True)
class Item:
    op: str
    target: str
    kind: str
    platform: str
    detail: str  # the started program's arguments, masked and shortened


def _detail(argv: Sequence[str]) -> str:
    text = redact.mask_text(shlex.join(argv))
    return text if len(text) <= DETAIL_CHARS else text[: DETAIL_CHARS - 1] + "…"


def windows_program(argv: Sequence[str]) -> tuple[str, list[str]] | None:
    """The Windows program a WSL process stands for, with its arguments.

    WSL runs a Windows program through its own ``/init``, which stays behind as
    a Linux process for as long as the Windows one lives. Its arguments are
    ``/init <path> <path> <the program's arguments...>``.
    """
    if len(argv) >= 3 and argv[0] == "/init" and argv[1] == argv[2] and "/" in argv[1]:
        return posixpath.basename(argv[1]).lower(), list(argv[3:])
    return None


def read(argv: Sequence[str], exe: str, *, cwd: str, home: str) -> list[Item]:
    """The observation rows one started program gives."""
    windows = windows_program(argv)
    if windows is not None:
        name, arguments = windows
        detail = _detail([name, *arguments])
        items = [Item("exec", name, "command", WINDOWS, detail)]
        for word in arguments:
            # Windows arguments are not read as paths: their syntax is not the shell's.
            if static._URL.match(word) and (host := static._host(word)):
                items.append(Item("network", host, "host", WINDOWS, detail))
        return list(dict.fromkeys(items))
    detail = _detail(argv)
    # Asking whether a name exists reads no file: it is the same question ``ls`` asks.
    actions = static.argv_actions(list(argv), cwd=cwd, home=home, exists=os.path.lexists)
    if not any(a.kind == "command" for a in actions) and exe and not exe.endswith(" (deleted)"):
        # A program that rewrote its own arguments, or has an unusual name: name it by its file.
        actions.insert(0, static.Action("exec", posixpath.basename(exe), "command"))
    return [Item(a.op, a.target, a.kind, LINUX, detail) for a in actions]


def address_target(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


def is_address(target: str) -> bool:
    """Whether a network target is a bare address rather than a name."""
    host = target
    if target.startswith("["):
        host = target[1:].split("]", 1)[0]
    elif target.count(":") == 1:
        host = target.split(":", 1)[0]
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def verdict(
    op: str,
    target: str,
    kind: str,
    platform: str,
    expected: Sequence[compare.Expected] | None,
    *,
    cwd: str,
    home: str,
    asked: bool,
    named_network: bool,
) -> compare.Verdict:
    def judge(name: str) -> compare.Verdict:
        return compare.judge_os(
            compare.Observed(op, name, kind),
            expected,
            cwd=cwd,
            home=home,
            asked=asked,
            notable=kind == "command" and (platform == WINDOWS or target in NOTABLE_PROGRAMS),
            by_address=kind == "host" and is_address(target),
            named_network=named_network,
        )

    judged = judge(target)
    if judged.verdict != compare.IN_SCOPE and platform == WINDOWS and kind == "command" and target.endswith(".exe"):
        # An explanation that says "ping" covers ping.exe.
        short = judge(target[:-4])
        if short.verdict == compare.IN_SCOPE:
            return short
    return judged


def names_a_host(expected: Sequence[compare.Expected] | None, rows: Sequence[tuple[str, str]]) -> bool:
    """Whether a call named any host: in its explanation or among (kind, target) rows seen."""
    return any(e.op == "network" for e in expected or ()) or any(
        kind == "host" and not is_address(target) for kind, target in rows
    )


def settle(
    conn: sqlite3.Connection,
    call_id: str,
    expected: Sequence[compare.Expected] | None,
    *,
    cwd: str,
    home: str,
    asked: bool,
) -> None:
    """Bring a call's OS-level rows in line with its hook-level rows and explanation.

    An OS-level row that only repeats what the call's own input showed is
    dropped: the point of these rows is what the input did not show. The rest
    are judged again, since the explanation may have arrived after them.
    """
    rows = conn.execute(
        "SELECT id, source, op, target, target_kind, platform FROM observations WHERE call_id = ? ORDER BY id",
        (call_id,),
    ).fetchall()
    shown = {(r["op"], r["target"], r["target_kind"]) for r in rows if r["source"] == "hook"}
    named = names_a_host(expected, [(r["target_kind"], r["target"]) for r in rows])
    for row in rows:
        if row["source"] != "os":
            continue
        if (row["op"], row["target"], row["target_kind"]) in shown:
            conn.execute("DELETE FROM observations WHERE id = ?", (row["id"],))
            continue
        judged = verdict(
            row["op"], row["target"], row["target_kind"], row["platform"], expected,
            cwd=cwd, home=home, asked=asked, named_network=named,
        )
        conn.execute(
            "UPDATE observations SET verdict = ?, verdict_reason = ? WHERE id = ?",
            (judged.verdict, judged.reason, row["id"]),
        )
