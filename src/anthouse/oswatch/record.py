"""Tying what was seen at OS level to the calls on record, and storing it.

A root (the shell of one command) is matched to a call by time and by text:
its start must fall inside the call's run, and the command the call recorded
should appear in the shell's own arguments. Until a match is found what was
seen under the root waits here; if none is found some time after the root
ended, it is stored against the session alone.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any

from .. import compare, redact
from ..store import db
from . import rules
from .track import Key, Seen

SLACK = 2.0  # seconds a root may start before its call's recorded start: the hook writes that a little late
EDGE = 0.05  # seconds of give at a window's end: the kernel counts start times in steps of 1/100 s
WAIT_FOR_TEXT = 3.0  # seconds after a root ended before a match by time alone is taken
GIVE_UP = 20.0  # seconds after a root ended before its rows are stored without a call
PAIR_WINDOW = 3.0  # seconds between a Windows program's two sightings (in WSL and on Windows)
MATCH_CHARS = 200
SHELLS = frozenset({"bash", "sh", "zsh", "dash", "ksh", "fish"})


def _epoch(iso: str | None) -> float | None:
    if not iso:
        return None
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _squash(text: str) -> str:
    """Text with quoting and spacing removed, so a command can be found inside its shell's arguments."""
    return "".join(ch for ch in text if not ch.isspace() and ch not in "'\"\\")


def is_command_shell(argv: tuple[str, ...]) -> bool:
    """Whether a root is a shell that was handed a command, the way an agent runs one."""
    return bool(argv) and argv[0].rsplit("/", 1)[-1] in SHELLS and "-c" in argv[1:4]


def match_call(
    calls: list[dict[str, Any]],
    *,
    started: float,
    argv: tuple[str, ...],
    taken: frozenset[str] | set[str] = frozenset(),
    by_time: bool = True,
) -> str | None:
    """Pick the call a root belongs to, or None when that cannot be told.

    Each call is a dict with ``call_id``, ``ts`` and ``ended`` (seconds, ``ended``
    None while running), ``duration_ms`` and ``command`` (as stored: masked).
    A call in ``taken`` already has its root: one command runs in one shell.

    The command's text inside the root's own arguments is what ties the two.
    When several calls fit, the one that says the most wins, then the nearest
    in time. Time alone is a guess, taken only when ``by_time`` allows it and
    exactly one call fits. Only a shell that was handed a command is ever tied.
    """
    if not is_command_shell(argv):
        return None  # the engine's own git, another tool's hook: no call's command runs in it
    text = _squash(redact.mask_text(" ".join(argv)))
    by_text: list[tuple[int, float, str]] = []
    timed: list[str] = []
    for call in calls:
        if call["call_id"] in taken:
            continue
        ended = call.get("ended")
        if ended is not None:
            duration = call.get("duration_ms")
            begin = ended - duration / 1000 if duration is not None else min(call["ts"], ended)
            if not begin - SLACK <= started <= ended + EDGE:
                continue
        else:
            begin = call["ts"]
            if started < begin - SLACK:
                continue
        needle = call.get("needle")
        if needle is None:
            needle = _squash((call.get("command") or "")[: MATCH_CHARS * 4])[:MATCH_CHARS]
        if needle and needle in text:
            by_text.append((-len(needle), abs(started - begin), call["call_id"]))
        elif ended is not None:
            timed.append(call["call_id"])
    if by_text:
        return min(by_text)[2]
    if by_time and len(timed) == 1:
        return timed[0]
    return None


@dataclass
class _Pending:
    session_id: str
    started: float = 0.0
    argv: tuple[str, ...] = ()
    items: list[tuple[float, int, rules.Item]] = field(default_factory=list)
    ended: float | None = None
    call_id: str | None = None
    settled: bool = False  # a call was found, or the search was given up
    stored: set[tuple[str, str, str]] = field(default_factory=set)


@dataclass
class _StandIn:
    """The WSL-side sighting of a Windows program, waiting for its Windows-side one."""

    name: str
    started: float
    root: Key
    arguments: str = ""  # what it was started with, squashed, to tell two of the same name apart
    claimed: bool = False


@dataclass
class Recorder:
    conn: sqlite3.Connection
    home: str
    stats: dict[str, int] = field(default_factory=lambda: {
        "programs": 0, "connections": 0, "stored": 0, "tied by text": 0, "tied by time": 0, "not tied": 0})
    _claims: dict[str, Key] = field(default_factory=dict)  # call -> the root that is its shell
    _needles: dict[str, str] = field(default_factory=dict)  # call -> its command, ready to be looked for
    _pending: dict[Key, _Pending] = field(default_factory=dict)
    _standins: list[_StandIn] = field(default_factory=list)
    _windows_roots: dict[int, Key] = field(default_factory=dict)
    _windows_waiting: list[tuple[float, dict[str, Any]]] = field(default_factory=list)
    _connections: set[tuple[Key, str]] = field(default_factory=set)

    def _for(self, root: Key, session_id: str) -> _Pending:
        if root not in self._pending:
            self._pending[root] = _Pending(session_id)
        return self._pending[root]

    # -- what the Linux side saw ------------------------------------------------

    def program(self, seen: Seen, now: float) -> list[rules.Item]:
        pending = self._for(seen.root, seen.session_id)
        if seen.is_root:
            pending.started, pending.argv = seen.started, seen.argv
            return []
        cwd = seen.cwd or self._session(seen.session_id)[0]
        items = rules.read(seen.argv, seen.exe, cwd=cwd, home=self.home)
        pending.items.extend((now, seen.pid, item) for item in items)
        self.stats["programs"] += 1
        windows = rules.windows_program(seen.argv)
        if windows is not None:
            self._standins.append(_StandIn(windows[0], seen.started, seen.root, _squash(" ".join(windows[1]))))
        return items

    def connection(self, root: Key, pid: int, host: str, port: int, now: float, *,
                   platform: str = rules.LINUX, detail: str = "") -> rules.Item | None:
        pending = self._pending.get(root)
        target = rules.address_target(host, port)
        if pending is None or (root, target) in self._connections:
            return None
        self._connections.add((root, target))
        item = rules.Item("network", target, "host", platform, detail)
        pending.items.append((now, pid, item))
        self.stats["connections"] += 1
        return item

    def ended(self, root: Key, now: float) -> None:
        if root in self._pending and self._pending[root].ended is None:
            self._pending[root].ended = now

    # -- what the Windows side saw ------------------------------------------------

    def windows(self, event: dict[str, Any], now: float) -> list[rules.Item]:
        """Take one line from the Windows probe; times in it are already on this side's clock."""
        made: list[rules.Item] = []
        kind = event.get("t")
        if kind == "root":
            if not self._pair(event):
                self._windows_waiting.append((now, event))
        elif kind in ("proc", "conn"):
            root = self._windows_roots.get(int(event.get("root") or 0))
            if root is None:
                self._windows_waiting.append((now, event))
            elif (item := self._windows_item(event, root, now)) is not None:
                made.append(item)
        return made

    def _pair(self, event: dict[str, Any]) -> bool:
        name, started = str(event.get("name") or "").lower(), float(event.get("started") or 0)
        # Two of the same program started at once are told apart by what they were started with:
        # the Windows side's command line holds the arguments the WSL side saw.
        line = _squash(str(event.get("cmdline") or ""))
        close = [
            (not (s.arguments and s.arguments in line), abs(s.started - started), s) for s in self._standins
            if not s.claimed and s.name == name and abs(s.started - started) <= PAIR_WINDOW
        ]
        if not close:
            return False
        standin = min(close, key=lambda entry: entry[:2])[2]
        standin.claimed = True
        self._windows_roots[int(event["pid"])] = standin.root
        return True

    def _windows_item(self, event: dict[str, Any], root: Key, now: float) -> rules.Item | None:
        pending = self._pending.get(root)
        if pending is None:
            return None
        name = str(event.get("name") or "").lower()
        if event["t"] == "conn":
            return self.connection(root, int(event["pid"]), str(event["host"]), int(event["port"]), now,
                                   platform=rules.WINDOWS, detail=name)
        if not name or name in rules.WINDOWS_NOISE:
            return None
        text = redact.mask_text(str(event.get("cmdline") or name))
        detail = text if len(text) <= rules.DETAIL_CHARS else text[: rules.DETAIL_CHARS - 1] + "…"
        item = rules.Item("exec", name, "command", rules.WINDOWS, detail)
        pending.items.append((now, int(event["pid"]), item))
        self.stats["programs"] += 1
        return item

    # -- storing --------------------------------------------------------------------

    def flush(self, now: float) -> None:
        """Match what can be matched and store what is ready."""
        waiting, self._windows_waiting = self._windows_waiting, []
        for since, event in waiting:
            if now - since > PAIR_WINDOW + GIVE_UP:
                continue  # a Windows program nobody in a followed session started
            if event.get("t") == "root":
                if not self._pair(event):
                    self._windows_waiting.append((since, event))
            elif int(event.get("root") or 0) in self._windows_roots:
                self._windows_item(event, self._windows_roots[int(event["root"])], now)
            else:
                self._windows_waiting.append((since, event))
        self._standins = [s for s in self._standins if now - s.started < 3600]

        calls: dict[str, list[dict[str, Any]]] = {}
        # Oldest first, so that of two shells running the same command the earlier takes the earlier call.
        for root, pending in sorted(self._pending.items(), key=lambda entry: entry[1].started):
            if not pending.settled:
                self._tie(root, pending, calls, now)
        # Only now is anything forgotten: a call must stay taken while the others are being tied.
        for root, pending in list(self._pending.items()):
            if pending.settled and pending.items:
                self._store(pending)
            if pending.settled and pending.ended is not None and now - pending.ended > GIVE_UP + PAIR_WINDOW:
                del self._pending[root]
                self._claims = {call: r for call, r in self._claims.items() if r != root}
                self._connections = {c for c in self._connections if c[0] != root}
                self._windows_roots = {pid: r for pid, r in self._windows_roots.items() if r != root}

    def finish(self, now: float) -> None:
        """Watching is over: store what is still held, tied as well as it can be."""
        self.flush(now)
        for pending in self._pending.values():
            if pending.ended is None:
                pending.ended = now
        self.flush(now + GIVE_UP + PAIR_WINDOW + 1)

    def _tie(self, root: Key, pending: _Pending, cache: dict[str, list[dict[str, Any]]], now: float) -> None:
        if not pending.started:
            # No shell is known for these: its children were seen first, or they were taken in by
            # their session mark alone. Once they are over there is nothing left to wait for.
            if pending.ended is not None and now - pending.ended > WAIT_FOR_TEXT:
                pending.settled = True
                self.stats["not tied"] += 1
            return
        over = now - pending.ended if pending.ended is not None else None
        if not is_command_shell(pending.argv):
            # Not (or not yet: a new process is first a copy of the agent) a command's shell.
            if over is not None:
                pending.settled = True
                self.stats["not tied"] += 1
            return
        calls = self._calls(pending.session_id, cache)
        taken = {call for call, other in self._claims.items() if other != root}
        how = "tied by text"
        call_id = match_call(calls, started=pending.started, argv=pending.argv, taken=taken, by_time=False)
        if call_id is None and over is not None and over > WAIT_FOR_TEXT:
            # The call may only have been written down after it ran; it has had its time to show up.
            how = "tied by time"
            call_id = match_call(calls, started=pending.started, argv=pending.argv, taken=taken)
        if call_id is not None:
            pending.call_id, pending.settled = call_id, True
            self._claims[call_id] = root
            self.stats[how] += 1
        elif over is not None and over > GIVE_UP:
            pending.settled = True
            self.stats["not tied"] += 1

    def _session(self, session_id: str) -> tuple[str, str]:
        row = self.conn.execute("SELECT cwd, home FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
        return (row["cwd"], row["home"]) if row is not None else ("/", self.home)

    def _calls(self, session_id: str, cache: dict[str, list[dict[str, Any]]]) -> list[dict[str, Any]]:
        """The session's recent Bash calls. Read once per flush, and only when a shell waits to be tied."""
        if session_id in cache:
            return cache[session_id]
        calls = cache[session_id] = []
        for row in self.conn.execute(
            """
            SELECT call_id, ts, ended_at, duration_ms, raw_input_masked FROM calls
            WHERE session_id = ? AND tool = 'Bash' ORDER BY ts DESC LIMIT 200
            """,
            (session_id,),
        ):
            ts = _epoch(row["ts"])
            if ts is None:
                continue
            needle = self._needles.get(row["call_id"])
            if needle is None:  # a call's command does not change: work it out once
                try:
                    command = json.loads(row["raw_input_masked"]).get("command") or ""
                except (ValueError, AttributeError):
                    command = ""
                if len(self._needles) > 2000:
                    self._needles.clear()
                needle = self._needles[row["call_id"]] = _squash(command[: MATCH_CHARS * 4])[:MATCH_CHARS]
            calls.append({
                "call_id": row["call_id"], "ts": ts, "ended": _epoch(row["ended_at"]),
                "duration_ms": row["duration_ms"], "needle": needle,
            })
        return calls

    def _store(self, pending: _Pending) -> None:
        cwd, home = self._session(pending.session_id)
        expected, asked = None, False
        shown: set[tuple[str, str, str]] = set(pending.stored)
        if pending.call_id is not None:
            call = self.conn.execute(
                "SELECT prompted, (SELECT 1 FROM intents i WHERE i.call_id = c.call_id) AS explained "
                "FROM calls c WHERE call_id = ?", (pending.call_id,),
            ).fetchone()
            asked = bool(call["prompted"]) if call is not None else False
            if call is not None and call["explained"]:
                expected = [
                    compare.Expected(r["path_or_glob"], r["op"]) for r in self.conn.execute(
                        "SELECT path_or_glob, op FROM intent_targets WHERE call_id = ?", (pending.call_id,))
                ]
            shown |= {
                (r["op"], r["target"], r["target_kind"]) for r in self.conn.execute(
                    "SELECT op, target, target_kind FROM observations WHERE call_id = ?", (pending.call_id,))
            }
        named = rules.names_a_host(
            expected, [(kind, target) for _, target, kind in shown] + [(i.kind, i.target) for _, _, i in pending.items]
        )
        with self.conn:
            for seen_at, pid, item in pending.items:
                item = replace(item, target=redact.clean(item.target), detail=redact.clean(item.detail))
                key = (item.op, item.target, item.kind)
                if key in shown:
                    continue
                shown.add(key)
                pending.stored.add(key)
                judged = rules.verdict(
                    item.op, item.target, item.kind, item.platform, expected,
                    cwd=cwd, home=home, asked=asked, named_network=named,
                )
                db.insert_observation(
                    self.conn, session_id=pending.session_id, call_id=pending.call_id, ts=_iso(seen_at),
                    op=item.op, target=item.target, target_kind=item.kind, verdict=judged.verdict,
                    verdict_reason=judged.reason, source="os", pid=pid, platform=item.platform, detail=item.detail,
                )
                self.stats["stored"] += 1
        pending.items.clear()
