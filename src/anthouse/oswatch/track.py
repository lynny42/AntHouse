"""Following the programs an agent starts, from snapshots of the process table.

The agent's own process is known (a hook recorded it). Each program it starts
directly is a *root*: for a shell command that is the shell the command runs
in. Everything below a root belongs to it, found two ways:

- by parent: a new process whose parent is already followed;
- by session id: the agent starts each command's shell as a session leader,
  and a child that detaches itself (``cmd &`` in a subshell, ``nohup``) keeps
  that session id even after its parent is gone.

A process that makes a session of its own and whose parent ends before the
next snapshot (a daemon, or ``setsid prog &`` in a shell with job control) has
neither tie left. For those there is a third way:

- by mark: Claude Code gives every shell it starts the session's id in an
  environment variable, and what the shell starts inherits it. A new process
  that carries the id of a followed session is taken in. This was seen in
  Claude Code 2.1.334; it is not a documented promise. Where the mark is
  missing (another agent, or a program that clears its environment) such a
  process is lost, as is any process that lives shorter than the gap between
  two snapshots.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Protocol

from .procfs import Stat

Key = tuple[int, int]  # (pid, start time): one process, even after the pid is used again
SESSION_MARK = "CLAUDE_CODE_SESSION_ID"  # the session a Claude Code shell belongs to
AGENT_MARK = "CLAUDE_PID"  # the agent process that started it
YOUNG_LOOKS = 60  # looks during which a new process is read again each time: it may still become its program


class Reader(Protocol):
    def argv(self, pid: int) -> list[str]: ...
    def link(self, pid: int, name: str) -> str: ...
    # Optional: read_stat(pid) -> Stat | None, env_values(pid, names) -> dict[str, str]


@dataclass(frozen=True)
class Seen:
    """A program seen running under a root."""

    session_id: str
    root: Key
    pid: int
    argv: tuple[str, ...]
    exe: str
    cwd: str
    started: float  # seconds since the epoch, from the kernel's own start time
    is_root: bool


@dataclass
class _Member:
    key: Key
    ppid: int
    root: Key
    session_id: str
    report: bool
    argv: tuple[str, ...] = ()
    told: tuple[str, ...] | None = None  # the arguments last reported
    is_root: bool = False
    checks: int = 0


@dataclass
class Tracker:
    reader: Reader
    boot: float
    hz: int
    own_pid: int = 0
    ignore: Callable[[tuple[str, ...], str], bool] = lambda argv, exe: False
    _members: dict[int, _Member] = field(default_factory=dict)
    _sid_roots: dict[int, tuple[Key, str, bool]] = field(default_factory=dict)
    _known_agents: dict[Key, int] = field(default_factory=dict)  # agent -> the newest start time when first seen
    _asked: set[Key] = field(default_factory=set)  # processes whose mark was already read
    _ignored: set[Key] = field(default_factory=set)
    _live_roots: set[Key] = field(default_factory=set)

    def update(self, table: dict[int, Stat], agents: dict[Key, str]) -> tuple[list[Seen], list[Key]]:
        """Take a snapshot. Returns the programs newly seen and the roots that have ended.

        ``agents`` maps each agent process to its session id.
        """
        agents = {key: sid for key, sid in agents.items() if (s := table.get(key[0])) and s.start == key[1]}
        agent_pids = {key[0]: (key, sid) for key, sid in agents.items()}

        for pid in [p for p, m in self._members.items() if (s := table.get(p)) is None or s.start != m.key[1]]:
            del self._members[pid]
        sids = {stat.sid for stat in table.values()}
        for sid in [s for s in self._sid_roots if s not in sids]:
            del self._sid_roots[sid]
        self._asked = {key for key in self._asked if (s := table.get(key[0])) and s.start == key[1]}
        newest = max((stat.start for stat in table.values()), default=0)

        unrelated: set[int] = set()

        def place(stat: Stat, depth: int = 0) -> _Member | None:
            if stat.pid in self._members:
                return self._members[stat.pid]
            if stat.pid in unrelated or stat.pid in agent_pids or stat.pid == self.own_pid or depth > 64:
                return None
            member = None
            if stat.ppid in agent_pids:
                agent, session_id = agent_pids[stat.ppid]
                member = _Member((stat.pid, stat.start), stat.ppid, (stat.pid, stat.start), session_id,
                                 report=agent in self._known_agents, is_root=True)
            elif stat.ppid == self.own_pid:
                pass  # what the watcher itself starts is not the agent's doing
            else:
                parent = table.get(stat.ppid)
                above = place(parent, depth + 1) if parent is not None else None
                if above is not None:
                    member = _Member((stat.pid, stat.start), stat.ppid, above.root, above.session_id, above.report)
                elif stat.sid in self._sid_roots and not self._under_own(stat, table):
                    root, session_id, report = self._sid_roots[stat.sid]
                    member = _Member((stat.pid, stat.start), stat.ppid, root, session_id, report)
                else:
                    member = self._by_mark(stat, table, agents)
            if member is None:
                unrelated.add(stat.pid)
                return None
            self._members[stat.pid] = member
            return member

        seen: list[Seen] = []
        for stat in sorted(table.values(), key=lambda s: s.start):
            known = stat.pid in self._members
            member = place(stat)
            if member is not None and stat.sid == stat.pid and stat.pid not in self._sid_roots:
                # It leads a session: what it leaves behind keeps that session's number. Looked at on
                # every snapshot, not only the first: a command's shell may be caught in the instant
                # before it has made its session.
                self._sid_roots[stat.pid] = (member.root, member.session_id, member.report)
            if member is not None and not known:
                self._live_roots.add(member.root)
                seen.extend(self._look(member, table))
        for agent in agents:
            self._known_agents.setdefault(agent, newest)

        alive = {m.root for m in self._members.values()}
        ended = sorted(self._live_roots - alive)
        self._live_roots &= alive
        self._ignored &= alive
        return seen, ended

    def _by_mark(self, stat: Stat, table: dict[int, Stat], agents: dict[Key, str]) -> _Member | None:
        """Take in a process no parent or session ties to an agent, if it carries a followed session's mark."""
        key = (stat.pid, stat.start)
        read = getattr(self.reader, "env_values", None)
        if read is None or key in self._asked:
            return None
        self._asked.add(key)
        marks = read(stat.pid, (SESSION_MARK, AGENT_MARK))
        agent = next((a for a, session_id in agents.items() if session_id == marks.get(SESSION_MARK)), None)
        if agent is None or marks.get(AGENT_MARK, str(agent[0])) != str(agent[0]):
            return None
        if stat.start <= self._known_agents.get(agent, stat.start) or self._under_own(stat, table):
            return None  # it was there before this agent was watched, or the watcher started it
        # Which command? Only when it can hardly be another: one command shell of the session is
        # running, and nothing is left alive from any other command (a detached program of an earlier
        # one could have started this too). Otherwise it stands alone and is stored against the
        # session, which is all that is known. A wrong call is worse than none.
        session_id = agents[agent]
        commands = {root for root, owner, _ in self._sid_roots.values() if owner == session_id}
        alive = {
            m.root for m in self._members.values()
            if m.session_id == session_id and (m.root in commands or (m.root == m.key and not m.is_root))
        }
        shells = [
            root for root in alive
            if root not in self._ignored and root[1] <= stat.start
            and (above := table.get(root[0])) is not None and above.start == root[1]
            and (m := self._members.get(root[0])) is not None and m.is_root and m.report
        ]
        root = shells[0] if len(shells) == 1 and len(alive) == 1 else key
        return _Member(key, stat.ppid, root, agents[agent], report=True)

    def _under_own(self, stat: Stat, table: dict[int, Stat]) -> bool:
        hops = 0
        while stat is not None and hops < 64:
            if stat.pid == self.own_pid:
                return True
            stat, hops = table.get(stat.ppid), hops + 1
        return False

    def refresh(self, *, everything: bool = False) -> list[Seen]:
        """Read arguments again: a process becomes another program without changing its pid.

        A new process starts as a copy of its parent and only then turns into
        the program it was started for. Young processes are read on every call,
        the rest only when ``everything`` is set.
        """
        seen: list[Seen] = []
        stat_of = getattr(self.reader, "read_stat", None)
        for member in list(self._members.values()):
            young = member.checks < YOUNG_LOOKS
            if member.is_root and young and stat_of is not None and member.key[0] not in self._sid_roots:
                # A command's shell caught in the instant before it made its session: the next full
                # snapshot may come only after it is gone, and what it left behind would have no tie.
                stat = stat_of(member.key[0])
                if stat is not None and stat.start == member.key[1] and stat.sid == stat.pid:
                    self._sid_roots[stat.pid] = (member.root, member.session_id, member.report)
            if member.report and (everything or young):
                seen.extend(self._look(member, None))
        return seen

    def _look(self, member: _Member, table: dict[int, Stat] | None) -> Iterable[Seen]:
        if not member.report or member.root in self._ignored:
            return ()
        member.checks += 1
        argv = tuple(self.reader.argv(member.key[0]))
        if not argv or argv == member.told:
            return ()
        member.argv = argv
        exe = self.reader.link(member.key[0], "exe")
        if member.is_root and self.ignore(argv, exe):
            self._ignored.add(member.root)
            return ()
        parent = self._members.get(member.ppid)
        if not member.is_root and parent is not None and parent.argv == argv:
            return ()  # still the copy of its parent; it has not become its own program yet
        member.told = argv
        return (
            Seen(
                session_id=member.session_id,
                root=member.root,
                pid=member.key[0],
                argv=argv,
                exe=exe,
                cwd=self.reader.link(member.key[0], "cwd"),
                started=self.boot + member.key[1] / self.hz,
                is_root=member.is_root,
            ),
        )

    def busy(self) -> bool:
        """Whether anything an agent started is running now."""
        return bool(self._live_roots)

    def followed(self, *, young: bool = False) -> list[tuple[int, Key]]:
        """(pid, root) of every followed process that is reported; with ``young``, only those just started."""
        return [
            (m.key[0], m.root) for m in self._members.values()
            if m.report and m.root not in self._ignored and (not young or m.checks < YOUNG_LOOKS)
        ]
