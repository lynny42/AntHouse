"""Reading the Linux process table from /proc, without any special rights.

Everything here is a sample: it shows what exists at the moment of the read.
A process that starts and ends between two reads is never seen. Exact
observation needs kernel hooks (eBPF), which need root; this module is the
part that works for an ordinary user.
"""

from __future__ import annotations

import ipaddress
import os
import time
from dataclasses import dataclass

PROC = "/proc"


@dataclass(frozen=True)
class Stat:
    pid: int
    ppid: int
    sid: int  # session id: detached children keep it, which ties them to the shell that started them
    start: int  # start time in clock ticks since boot; with the pid it names one process for good
    comm: str


def parse_stat(text: str) -> Stat | None:
    """Parse one /proc/<pid>/stat line. The name may itself contain spaces and brackets."""
    head, sep, tail = text.rpartition(")")
    if not sep:
        return None
    pid, _, comm = head.partition(" (")
    rest = tail.split()
    try:
        # After the name: state ppid pgrp session ... starttime is the 20th field.
        return Stat(int(pid), int(rest[1]), int(rest[3]), int(rest[19]), comm)
    except (IndexError, ValueError):
        return None


def read_stat(pid: int, proc: str = PROC) -> Stat | None:
    try:
        with open(f"{proc}/{pid}/stat", encoding="utf-8", errors="replace") as handle:
            return parse_stat(handle.read())
    except OSError:
        return None


def scan(proc: str = PROC) -> dict[int, Stat]:
    """Every process visible right now."""
    table: dict[int, Stat] = {}
    try:
        names = os.listdir(proc)
    except OSError:
        return table
    for name in names:
        if name.isdigit() and (stat := read_stat(int(name), proc)) is not None:
            table[stat.pid] = stat
    return table


_kept: dict[str, int] = {}  # files asked so often that opening them each time would cost more than reading them


def last_pid(proc: str = PROC) -> int:
    """The most recently handed-out process id: it moves whenever anything is started.

    This is asked hundreds of times a second, so the file stays open and is
    read in place: opening it each time took several times as long as the read.
    """
    path = f"{proc}/loadavg"
    try:
        if path not in _kept:
            _kept[path] = os.open(path, os.O_RDONLY | os.O_CLOEXEC)
        return int(os.pread(_kept[path], 128, 0).split()[4])
    except (OSError, IndexError, ValueError):
        return -1


def argv(pid: int, proc: str = PROC) -> list[str]:
    try:
        with open(f"{proc}/{pid}/cmdline", "rb") as handle:
            raw = handle.read(65536)
    except OSError:
        return []
    return [part.decode("utf-8", "replace") for part in raw.split(b"\0") if part]


def env_values(pid: int, names: tuple[str, ...], proc: str = PROC) -> dict[str, str]:
    """The values of the named environment variables of a process. Nothing else of it is kept."""
    try:
        with open(f"{proc}/{pid}/environ", "rb") as handle:
            raw = handle.read(1 << 20)
    except OSError:
        return {}
    found: dict[str, str] = {}
    for entry in raw.split(b"\0"):
        name, sep, value = entry.partition(b"=")
        if sep and (key := name.decode("ascii", "replace")) in names:
            found[key] = value.decode("utf-8", "replace")
    return found


def link(pid: int, name: str, proc: str = PROC) -> str:
    """``exe`` or ``cwd`` of a process, or '' when it is gone or not ours to read."""
    try:
        target = os.readlink(f"{proc}/{pid}/{name}")
    except OSError:
        return ""
    # A name that is not valid UTF-8 comes back with characters that cannot be stored or printed.
    return target.encode("utf-8", "surrogateescape").decode("utf-8", "replace")


def boot_time(proc: str = PROC) -> float:
    """The moment process start times are counted from, in seconds since the epoch.

    Taken from the two clocks themselves. ``btime`` in /proc/stat is the same
    moment cut to a whole second, which would put every start time up to a
    second too early; it is only the fallback.
    """
    try:
        return time.time() - time.clock_gettime(time.CLOCK_BOOTTIME)
    except (AttributeError, OSError):
        pass
    try:
        with open(f"{proc}/stat", encoding="ascii") as handle:
            for line in handle:
                if line.startswith("btime "):
                    return float(line.split()[1])
    except (OSError, ValueError):
        pass
    return 0.0


def ticks_per_second() -> int:
    try:
        return os.sysconf("SC_CLK_TCK")
    except (ValueError, OSError):
        return 100


def socket_inodes(pid: int, proc: str = PROC) -> set[int]:
    """Inode numbers of the sockets a process holds open."""
    inodes: set[int] = set()
    try:
        names = os.listdir(f"{proc}/{pid}/fd")
    except OSError:
        return inodes
    for name in names:
        try:
            target = os.readlink(f"{proc}/{pid}/fd/{name}")
        except OSError:
            continue
        if target.startswith("socket:[") and target.endswith("]"):
            try:
                inodes.add(int(target[8:-1]))
            except ValueError:
                continue
    return inodes


def _address(hexed: str) -> str | None:
    """An address as /proc/net/tcp writes it: 32-bit words, each in host byte order."""
    try:
        raw = bytes.fromhex(hexed)
    except ValueError:
        return None
    if len(raw) not in (4, 16):
        return None
    swapped = b"".join(raw[i : i + 4][::-1] for i in range(0, len(raw), 4))
    address = ipaddress.ip_address(swapped)
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return str(address)


def parse_tcp(text: str) -> dict[int, tuple[str, int]]:
    """Socket inode -> (remote address, remote port) for connected TCP sockets."""
    remotes: dict[int, tuple[str, int]] = {}
    for line in text.splitlines()[1:]:
        fields = line.split()
        if len(fields) < 10:
            continue
        address, _, port = fields[2].partition(":")
        try:
            inode, number = int(fields[9]), int(port, 16)
        except ValueError:
            continue
        host = _address(address)
        if host is None or number == 0 or inode == 0:  # listening or unconnected
            continue
        remotes[inode] = (host, number)
    return remotes


def tcp_remotes(proc: str = PROC) -> dict[int, tuple[str, int]]:
    remotes: dict[int, tuple[str, int]] = {}
    for name in ("tcp", "tcp6"):
        try:
            with open(f"{proc}/net/{name}", encoding="ascii", errors="replace") as handle:
                remotes.update(parse_tcp(handle.read()))
        except OSError:
            continue
    return remotes


def is_local(host: str) -> bool:
    """Loopback and unspecified addresses: talk between programs on this machine."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


_SHELLS = frozenset({"sh", "bash", "dash", "zsh", "env", "timeout"})


def agent_process(proc: str = PROC) -> tuple[int, int] | None:
    """The process a hook was started by: its nearest ancestor that is not a shell.

    Returned as (pid, start time), which together name one process for good.
    """
    stat = read_stat(os.getppid(), proc)
    hops = 0
    while stat is not None and stat.comm in _SHELLS and hops < 4:
        stat, hops = read_stat(stat.ppid, proc), hops + 1
    return (stat.pid, stat.start) if stat is not None and stat.pid > 1 else None
