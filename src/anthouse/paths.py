"""Path normalisation and scope matching.

Everything here is pure string work: the filesystem is never touched, so a
path in an audit record cannot make this code read or follow anything.
Symlinks are therefore not resolved; that is a known limit of hook-level
observation and is what the OS-level collector is for.
"""

from __future__ import annotations

import posixpath
import re
from functools import lru_cache

_GLOB_CHARS = frozenset("*?[")
MAX_DEEP_WILDCARDS = 3  # "**" per pattern; real ones use one or two
MAX_WILDCARDS = 8  # "*" characters per pattern
_NEVER = re.compile(r"(?!)")


def has_glob(pattern: str) -> bool:
    return any(c in _GLOB_CHARS for c in pattern)


def normalize(path: str, *, cwd: str, home: str) -> str:
    """Return an absolute, dot-free form of ``path`` (which may be a glob)."""
    p = path.strip()
    if p == "~":
        p = home
    elif p.startswith("~/"):
        p = posixpath.join(home, p[2:])
    if not p.startswith("/"):
        p = posixpath.join(cwd, p)
    n = posixpath.normpath(p)
    if n.startswith("//"):  # normpath keeps a leading double slash
        n = "/" + n.lstrip("/")
    return n


@lru_cache(maxsize=4096)
def _glob_regex(pattern: str) -> re.Pattern[str]:
    """Translate a path glob to a regex.

    ``*`` and ``?`` stay inside one path segment, ``**`` crosses segments,
    and a trailing ``/**`` also matches the directory itself.
    """
    # Patterns are written by a model: one with many "**" makes matching take
    # seconds, and "[z-a]" is not a valid set. Runs of stars are one "**", and a
    # pattern that still cannot be used matches nothing.
    pattern = re.sub(r"\*{3,}", "**", pattern)
    if pattern.count("**") > MAX_DEEP_WILDCARDS or pattern.count("*") > MAX_WILDCARDS:
        return _NEVER
    out: list[str] = []
    i, n = 0, len(pattern)
    while i < n:
        c = pattern[i]
        if pattern.startswith("/**", i) and i + 3 == n:
            out.append("(?:/.*)?")
            break
        if c == "*":
            if pattern.startswith("**", i):
                i += 2
                if pattern.startswith("/", i):
                    out.append("(?:.*/)?")
                    i += 1
                else:
                    out.append(".*")
                continue
            out.append("[^/]*")
        elif c == "?":
            out.append("[^/]")
        elif c == "[":
            end = pattern.find("]", i + 2)
            if end == -1:
                out.append(re.escape(c))
            else:
                body = pattern[i + 1 : end]
                negate = body[:1] in ("!", "^")
                if negate:
                    body = body[1:]
                body = re.sub(r"([\\\[\]^])", r"\\\1", body)
                out.append("[" + ("^/" if negate else "") + body + "]")
                i = end
        else:
            out.append(re.escape(c))
        i += 1
    try:
        return re.compile("".join(out))
    except re.error:
        return _NEVER


def matches(pattern: str, target: str, *, cwd: str, home: str) -> bool:
    """Does the expected ``pattern`` cover the already-normalised ``target``?

    A pattern without glob characters names a file or a directory; as a
    directory it covers everything beneath it.
    """
    names_directory = pattern.rstrip().endswith("/")
    pat = normalize(pattern, cwd=cwd, home=home)
    if not has_glob(pat):
        return target == pat or target.startswith(pat.rstrip("/") + "/")
    if names_directory:
        pat += "/**"
    return _glob_regex(pat).fullmatch(target) is not None


def is_under(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip("/") + "/")


def locate(target: str, kind: str, *, cwd: str, home: str) -> tuple[str, str]:
    """Place a target in one of the dashboard's roots.

    Returns ``(root, relative)`` where root is one of ``project``, ``home``,
    ``system``, ``network`` or ``command``.
    """
    if kind == "host":
        return "network", target
    if kind == "command":
        return "command", target
    if is_under(target, cwd):
        return "project", target[len(cwd.rstrip("/")) :].lstrip("/")
    if is_under(target, home):
        return "home", target[len(home.rstrip("/")) :].lstrip("/")
    return "system", target.lstrip("/")
