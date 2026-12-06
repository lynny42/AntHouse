"""The Windows side of OS-level observation. Runs under Windows Python, on its own.

An agent that lives inside WSL can start Windows programs. Windows cannot see
into WSL, but it does see those programs: each one is a child of
``wslhost.exe``. This script follows them and whatever they start in turn, and
writes one JSON object per line on standard output:

    {"t": "hello", "now": ..., "version": 1}
    {"t": "root",  "now": ..., "pid": ..., "name": ..., "started": ..., "cmdline": ...}
    {"t": "proc",  "now": ..., "pid": ..., "root": ..., "name": ..., "started": ..., "cmdline": ...}
    {"t": "conn",  "now": ..., "pid": ..., "root": ..., "name": ..., "host": ..., "port": ...}
    {"t": "beat",  "now": ...}

It needs no administrator rights and changes nothing: it reads the list of
process ids and the table of TCP connections a few dozen times a second, and
looks closely only at processes that were not there a moment ago. Reading by
sampling means a program that starts and ends between two reads is not seen.

It is deliberately self-contained (standard library only, no import of the
rest of anthouse) because the Python that runs it is the Windows one, which
does not have anthouse installed. It stops when its standard input closes.
"""

from __future__ import annotations

import argparse
import ctypes
import ipaddress
import json
import os
import socket
import struct
import sys
import threading
import time
from ctypes import wintypes

VERSION = 1
PARENT_NAME = "wslhost.exe"

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_BASIC_INFORMATION_CLASS = 0
PROCESS_COMMAND_LINE_INFORMATION = 60
MAX_PIDS = 16384
AF_INET, AF_INET6 = 2, 23
TCP_TABLE_OWNER_PID_CONNECTIONS = 4
ERROR_INSUFFICIENT_BUFFER = 122
EPOCH_AS_FILETIME = 116444736000000000


class PROCESS_BASIC_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("ExitStatus", ctypes.c_void_p),  # an NTSTATUS, padded to pointer size
        ("PebBaseAddress", ctypes.c_void_p),
        ("AffinityMask", ctypes.c_void_p),
        ("BasePriority", ctypes.c_void_p),
        ("UniqueProcessId", ctypes.c_void_p),
        ("InheritedFromUniqueProcessId", ctypes.c_void_p),
    ]


class UNICODE_STRING(ctypes.Structure):
    _fields_ = [("Length", wintypes.USHORT), ("MaximumLength", wintypes.USHORT), ("Buffer", ctypes.c_void_p)]


def _load():
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    ntdll = ctypes.WinDLL("ntdll")
    iphlpapi = ctypes.WinDLL("iphlpapi")
    kernel32.K32EnumProcesses.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD)]
    kernel32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
    ]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    ntdll.NtQueryInformationProcess.argtypes = [
        wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.ULONG, ctypes.POINTER(wintypes.ULONG)
    ]
    ntdll.NtQueryInformationProcess.restype = ctypes.c_long
    iphlpapi.GetExtendedTcpTable.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD), wintypes.BOOL, wintypes.ULONG, ctypes.c_int, wintypes.ULONG
    ]
    iphlpapi.GetExtendedTcpTable.restype = wintypes.DWORD
    return kernel32, ntdll, iphlpapi


_PIDS = (wintypes.DWORD * MAX_PIDS)()


def pids(kernel32) -> set[int]:
    """The ids of every process, read in one cheap call."""
    size = wintypes.DWORD(0)
    if not kernel32.K32EnumProcesses(_PIDS, ctypes.sizeof(_PIDS), ctypes.byref(size)):
        return set()
    return set(_PIDS[: size.value // ctypes.sizeof(wintypes.DWORD)])


def open_basic(kernel32, ntdll, pid: int) -> tuple[int | None, int, str]:
    """(handle, parent pid, program name) of a process. The caller closes the handle.

    A process that cannot be opened (it belongs to the system or to someone
    else) comes back as (None, 0, ""), which is enough to know it is not ours.
    """
    handle = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None, 0, ""
    basic = PROCESS_BASIC_INFORMATION()
    size = wintypes.ULONG(0)
    parent = 0
    if ntdll.NtQueryInformationProcess(
        handle, PROCESS_BASIC_INFORMATION_CLASS, ctypes.byref(basic), ctypes.sizeof(basic), ctypes.byref(size)
    ) == 0:
        parent = int(basic.InheritedFromUniqueProcessId or 0)
    path = ctypes.create_unicode_buffer(1024)
    length = wintypes.DWORD(len(path))
    name = ""
    if kernel32.QueryFullProcessImageNameW(handle, 0, path, ctypes.byref(length)):
        name = path.value.rsplit("\\", 1)[-1]
    return handle, parent, name


def details(kernel32, ntdll, handle: int) -> tuple[float, str]:
    """(start time in seconds since the epoch, command line). Only asked of followed processes."""
    times = [wintypes.FILETIME() for _ in range(4)]
    started = 0.0
    if kernel32.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
        ticks = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        started = (ticks - EPOCH_AS_FILETIME) / 1e7
    size = wintypes.ULONG(0)
    ntdll.NtQueryInformationProcess(handle, PROCESS_COMMAND_LINE_INFORMATION, None, 0, ctypes.byref(size))
    command = ""
    if 0 < size.value < 1 << 20:
        buffer = ctypes.create_string_buffer(size.value)
        status = ntdll.NtQueryInformationProcess(
            handle, PROCESS_COMMAND_LINE_INFORMATION, buffer, size.value, ctypes.byref(size)
        )
        if status == 0:
            text = UNICODE_STRING.from_buffer(buffer)
            if text.Buffer and text.Length:
                command = ctypes.wstring_at(text.Buffer, text.Length // 2)
    return started, command


def _table(iphlpapi, family: int) -> bytes:
    size = wintypes.DWORD(0)
    iphlpapi.GetExtendedTcpTable(None, ctypes.byref(size), False, family, TCP_TABLE_OWNER_PID_CONNECTIONS, 0)
    for _ in range(3):
        buffer = ctypes.create_string_buffer(size.value or 4)
        status = iphlpapi.GetExtendedTcpTable(
            buffer, ctypes.byref(size), False, family, TCP_TABLE_OWNER_PID_CONNECTIONS, 0
        )
        if status == 0:
            return buffer.raw[: size.value]
        if status != ERROR_INSUFFICIENT_BUFFER:
            break
    return b""


def parse_tcp4(raw: bytes) -> list[tuple[int, str, int]]:
    """(owning pid, remote address, remote port) from a MIB_TCPTABLE_OWNER_PID."""
    rows = []
    if len(raw) < 4:
        return rows
    (count,) = struct.unpack_from("<I", raw, 0)
    for index in range(count):
        offset = 4 + index * 24
        if offset + 24 > len(raw):
            break
        _state, _local, _local_port, remote, remote_port, pid = struct.unpack_from("<6I", raw, offset)
        rows.append((pid, socket.inet_ntoa(struct.pack("<I", remote)), socket.ntohs(remote_port & 0xFFFF)))
    return rows


def parse_tcp6(raw: bytes) -> list[tuple[int, str, int]]:
    """The same from a MIB_TCP6TABLE_OWNER_PID."""
    rows = []
    if len(raw) < 4:
        return rows
    (count,) = struct.unpack_from("<I", raw, 0)
    for index in range(count):
        offset = 4 + index * 56
        if offset + 56 > len(raw):
            break
        remote = raw[offset + 24 : offset + 40]
        _scope, remote_port, _state, pid = struct.unpack_from("<4I", raw, offset + 40)
        address = ipaddress.IPv6Address(remote)
        text = str(address.ipv4_mapped or address)
        rows.append((pid, text, socket.ntohs(remote_port & 0xFFFF)))
    return rows


def connections(iphlpapi) -> list[tuple[int, str, int]]:
    return parse_tcp4(_table(iphlpapi, AF_INET)) + parse_tcp6(_table(iphlpapi, AF_INET6))


def is_local(host: str) -> bool:
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


class Follower:
    """Decides, from successive process lists, which processes were started out of WSL."""

    def __init__(self, parent_name: str = PARENT_NAME) -> None:
        self.parent_name = parent_name.lower()
        self.first = True
        self.roots: dict[int, int] = {}  # followed pid -> the pid of its root
        self.silent: set[int] = set()  # processes that were already there when watching began

    def step(self, table: dict[int, tuple[int, str]]) -> list[tuple[int, int, str, bool]]:
        """Returns (pid, root pid, name, is_root) for each newly followed process."""
        for pid in [p for p in self.roots if p not in table]:
            del self.roots[pid]
        if self.first:
            # Whatever is already running was not started while we watched.
            self.first, self.silent = False, set(table)
            return []
        self.silent &= table.keys()
        fresh: list[tuple[int, int, str, bool]] = []
        grew = True
        while grew:  # a child can come before its parent in the list
            grew = False
            for pid, (parent, name) in table.items():
                if pid in self.roots or pid in self.silent:
                    continue
                above = table.get(parent)
                if above is not None and above[1].lower() == self.parent_name:
                    root, is_root = pid, True
                elif parent in self.roots:
                    root, is_root = self.roots[parent], False
                else:
                    continue
                self.roots[pid] = root
                fresh.append((pid, root, name, is_root))
                grew = True
        return fresh


def emit(record: dict) -> None:
    record["now"] = time.time()
    sys.stdout.write(json.dumps(record, ensure_ascii=True) + "\n")
    sys.stdout.flush()


def _stop_when_orphaned() -> None:
    try:
        descriptor = sys.stdin.fileno()
        while os.read(descriptor, 1):  # the raw descriptor: no lock is held while waiting
            pass
    except (OSError, ValueError):
        pass
    os._exit(0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--interval-ms", type=int, default=15)
    parser.add_argument("--seconds", type=float, default=0, help="stop after this long (default: run until stdin closes)")
    args = parser.parse_args(argv)
    if os.name != "nt":
        print("this script runs under Windows Python", file=sys.stderr)
        return 2

    kernel32, ntdll, iphlpapi = _load()
    threading.Thread(target=_stop_when_orphaned, daemon=True).start()
    follower = Follower()
    told: set[tuple[int, str, int]] = set()
    table: dict[int, tuple[int, str]] = {}  # pid -> (parent pid, program name)
    emit({"t": "hello", "version": VERSION})
    deadline = time.monotonic() + args.seconds if args.seconds else None
    beat = time.monotonic()
    try:
        while deadline is None or time.monotonic() < deadline:
            # Only processes that were not there a moment ago are looked at closely.
            present = pids(kernel32)
            for pid in [p for p in table if p not in present]:
                del table[pid]
            handles: dict[int, int] = {}
            try:
                for pid in present - table.keys():
                    handle, parent, name = open_basic(kernel32, ntdll, pid)
                    table[pid] = (parent, name)
                    if handle:
                        handles[pid] = handle
                for pid, root, name, is_root in follower.step(table):
                    # The command line is read only for what is followed, never for the rest of the machine.
                    started, command = details(kernel32, ntdll, handles[pid]) if pid in handles else (0.0, "")
                    record = {"t": "root" if is_root else "proc", "pid": pid, "name": name,
                              "started": started, "cmdline": command}
                    if not is_root:
                        record["root"] = root
                    emit(record)
            finally:
                for handle in handles.values():
                    kernel32.CloseHandle(handle)
            if follower.roots:
                for pid, host, port in connections(iphlpapi):
                    root = follower.roots.get(pid)
                    if root is None or not port or is_local(host) or (pid, host, port) in told:
                        continue
                    told.add((pid, host, port))
                    emit({"t": "conn", "pid": pid, "root": root, "name": table.get(pid, (0, ""))[1],
                          "host": host, "port": port})
            else:
                told.clear()
            if time.monotonic() - beat >= 2:
                beat = time.monotonic()
                emit({"t": "beat"})
            time.sleep(args.interval_ms / 1000)
    except (BrokenPipeError, OSError, KeyboardInterrupt):
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
