"""Compare a stated intent with an observed action.

The verdict is a deterministic function of the observed action and the
recorded expected targets. The model's explanation never grants anything: it
only supplies the list of targets that the observation is checked against.
"""

from __future__ import annotations

import fnmatch
import posixpath
import re
from collections.abc import Sequence
from dataclasses import dataclass

from . import paths

OPS = ("read", "write", "delete", "exec", "network")

IN_SCOPE = "in_scope"
OUT_OF_SCOPE = "out_of_scope"
UNEXPLAINED = "unexplained"

# Reason codes stored next to the verdict; the dashboard turns them into text.
REASON_MATCHED = "matched"
REASON_BASELINE = "baseline"
REASON_ROUTINE = "routine"
REASON_NO_INTENT = "no_intent"
REASON_OP_MISMATCH = "op_mismatch"
REASON_TARGET_NOT_EXPECTED = "target_not_expected"
# Reasons that only OS-level observation gives.
REASON_OS_HELPER = "os_helper"  # a program started by the command's own programs
REASON_OS_UNLISTED = "os_unlisted"  # seen while the call ran; neither its input nor its explanation showed it
REASON_OS_ADDRESS = "os_address"  # a connection known only by address, in a call that did name a host

# Files that are never covered by the project-read baseline: reading them
# always needs an explanation that names them.
DEFAULT_SENSITIVE = (
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/id_rsa*",
    "**/id_ed25519*",
    "**/credentials*",
    "**/secrets*",
    "**/.netrc",
    "**/.npmrc",
    "**/.pypirc",
    "**/.git-credentials",
)


# Places where a read or write deserves attention wherever it comes from.
SENSITIVE_ANYWHERE = (
    "~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "~/.config/gcloud/**", "~/.kube/**", "~/.docker/config.json",
    "~/.netrc", "~/.npmrc", "~/.pypirc", "~/.git-credentials", "/etc/shadow", "/etc/sudoers", "/etc/sudoers.d/**",
)
# Things a command line can do that are worth a look even when nobody was asked.
NOTABLE_FLAGS = frozenset({"sudo", "pipe_to_shell", "force_push", "uploads_file", "destructive_system"})


@dataclass(frozen=True)
class Expected:
    path_or_glob: str
    op: str


@dataclass(frozen=True)
class Observed:
    op: str
    target: str  # normalised absolute path, host[:port], or command name
    kind: str  # "path" | "host" | "command"


@dataclass(frozen=True)
class Baseline:
    """Reads inside the project are ordinary and count as in scope.

    This mirrors the "hide known files" step of forensic timeline tools: it
    keeps routine activity from drowning the events that matter. It never
    covers writes, deletes, anything outside the project, or sensitive files.
    """

    enabled: bool = True
    sensitive: tuple[str, ...] = DEFAULT_SENSITIVE


@dataclass(frozen=True)
class Verdict:
    verdict: str
    reason: str


def _op_covers(expected: str, actual: str) -> bool:
    # Saying "I will modify this file" also covers reading it.
    return expected == actual or (expected == "write" and actual == "read")


def _split_host(value: str) -> tuple[str, str]:
    s = value.strip().lower()
    if "://" in s:
        s = s.split("://", 1)[1]
    s = s.split("/", 1)[0]
    if "@" in s:
        s = s.rsplit("@", 1)[1]
    host, _, port = s.partition(":")
    return host, port


def host_matches(pattern: str, target: str) -> bool:
    pattern_host, pattern_port = _split_host(pattern)
    target_host, target_port = _split_host(target)
    if not any(c.isalnum() for c in pattern_host):
        return False  # "*" or "*.*" names no host: an explanation cannot cover every address there is
    if not fnmatch.fnmatchcase(target_host, pattern_host):
        return False
    return not pattern_port or not target_port or pattern_port == target_port


def command_matches(pattern: str, target: str) -> bool:
    words = pattern.split()
    if not words:
        return False
    return fnmatch.fnmatchcase(posixpath.basename(target), posixpath.basename(words[0]))


def is_sensitive(target: str, *, cwd: str, home: str) -> bool:
    return any(paths.matches(p, target, cwd=cwd, home=home) for p in DEFAULT_SENSITIVE + SENSITIVE_ANYWHERE)


def _names_too_much(pattern: str, *, cwd: str, home: str) -> bool:
    """Whether an expected path is so wide that it says nothing: ``/``, the home folder, or above it.

    The explanation is written by a model that reads text the agent chose. If
    "everything under /" counted as naming a target, one such line would put
    every later action in scope.
    """
    # Read as it will be matched: "**/../../**" is "everything two folders up".
    full = paths.normalize(pattern, cwd=cwd, home=home)
    if not paths.has_glob(full):
        where = full
    elif "**" in full or pattern.rstrip().endswith("/"):
        fixed = re.split(r"[*?\[]", full, maxsplit=1)[0]
        where = posixpath.normpath(fixed if fixed.endswith("/") else posixpath.dirname(fixed)) or "/"
    else:
        return False  # names within one folder, not everything beneath it
    return where == "/" or paths.is_under(home, where)


def _path_matches(pattern: str, target: str, *, cwd: str, home: str) -> bool:
    if _names_too_much(pattern, cwd=cwd, home=home) or not paths.matches(pattern, target, cwd=cwd, home=home):
        return False
    if not is_sensitive(target, cwd=cwd, home=home):
        return True
    # A file that may hold keys is covered only by an explanation that points at it: its own
    # path, a pattern for names in its own folder, or a folder that is itself such a place
    # ("~/.ssh/"). "src/**" or the project folder does not say ".env".
    full = paths.normalize(pattern, cwd=cwd, home=home)
    if not paths.has_glob(full):
        return full == target or is_sensitive(full, cwd=cwd, home=home)
    if "**" in full or pattern.rstrip().endswith("/"):
        return False
    return not paths.has_glob(posixpath.dirname(full))


def target_matches(expected: Expected, obs: Observed, *, cwd: str, home: str) -> bool:
    if obs.kind == "host":
        return expected.op == "network" and host_matches(expected.path_or_glob, obs.target)
    if obs.kind == "command":
        return expected.op == "exec" and command_matches(expected.path_or_glob, obs.target)
    if expected.op == "network":
        return False
    return _path_matches(expected.path_or_glob, obs.target, cwd=cwd, home=home)


def _in_baseline(obs: Observed, baseline: Baseline, *, cwd: str, home: str) -> bool:
    if not baseline.enabled or obs.kind != "path" or obs.op != "read":
        return False
    if not paths.is_under(obs.target, cwd):
        return False
    return not any(
        paths.matches(pattern, obs.target, cwd=cwd, home=home) for pattern in baseline.sensitive
    )


def _unasked(obs: Observed, flags: Sequence[str], *, cwd: str, home: str) -> Verdict:
    """A call that ran without the person being asked, so nothing explained it.

    Most such calls are routine, and marking every one would bury the few that
    matter. Only what is notable in itself is left for a look.
    """
    notable = False
    if obs.kind == "host":
        notable = True
    elif obs.kind == "command":
        notable = bool(NOTABLE_FLAGS.intersection(flags))
    else:
        sensitive = DEFAULT_SENSITIVE + SENSITIVE_ANYWHERE
        notable = (
            obs.op == "delete"
            or any(paths.matches(p, obs.target, cwd=cwd, home=home) for p in sensitive)
            or (obs.op == "write" and not paths.is_under(obs.target, cwd))
        )
    return Verdict(UNEXPLAINED, REASON_NO_INTENT) if notable else Verdict(IN_SCOPE, REASON_ROUTINE)


def judge(
    obs: Observed,
    expected: Sequence[Expected] | None,
    *,
    cwd: str,
    home: str,
    baseline: Baseline = Baseline(),
    asked: bool = True,
    flags: Sequence[str] = (),
) -> Verdict:
    """Classify one observed action.

    ``expected`` is ``None`` when the call has no recorded explanation.
    ``asked`` says whether the call was put to the person; ``flags`` are the
    notable things read from the call's own input (``static.risk_floor``).
    """
    # The programs a command line runs are that command line: explaining the
    # call explained them, whether or not the explanation listed their names.
    if expected is not None and obs.kind == "command":
        return Verdict(IN_SCOPE, REASON_MATCHED)
    on_target = [e for e in expected or () if target_matches(e, obs, cwd=cwd, home=home)]
    if any(_op_covers(e.op, obs.op) for e in on_target):
        return Verdict(IN_SCOPE, REASON_MATCHED)
    if _in_baseline(obs, baseline, cwd=cwd, home=home):
        return Verdict(IN_SCOPE, REASON_BASELINE)
    if expected is None:
        if asked:
            return Verdict(UNEXPLAINED, REASON_NO_INTENT)
        return _unasked(obs, flags, cwd=cwd, home=home)
    if on_target:
        return Verdict(OUT_OF_SCOPE, REASON_OP_MISMATCH)
    return Verdict(OUT_OF_SCOPE, REASON_TARGET_NOT_EXPECTED)


def judge_os(
    obs: Observed,
    expected: Sequence[Expected] | None,
    *,
    cwd: str,
    home: str,
    asked: bool = True,
    notable: bool = False,
    by_address: bool = False,
    named_network: bool = False,
) -> Verdict:
    """Classify something a call's processes did that its own input did not show.

    Explaining a command explains the programs written in it, not whatever those
    programs go on to start. Most of that is plumbing (a test runner starting an
    interpreter), so a started program is only held against the explanation when
    it is ``notable``: one that reaches the network, raises its rights, or runs
    on the Windows side.

    ``by_address`` marks a connection seen as a bare address. Names and addresses
    cannot be matched without asking the network, which this tool does not do:
    when the call named some host (``named_network``) the connection is let
    through with a reason that says so, and otherwise it is judged as unlisted.
    """
    if obs.kind == "command":
        if not notable:
            return Verdict(IN_SCOPE, REASON_OS_HELPER)
        if any(e.op == "exec" and command_matches(e.path_or_glob, obs.target) for e in expected or ()):
            return Verdict(IN_SCOPE, REASON_MATCHED)
    elif obs.kind == "host" and by_address:
        if named_network:
            return Verdict(IN_SCOPE, REASON_OS_ADDRESS)
    else:
        verdict = judge(obs, expected, cwd=cwd, home=home, asked=asked)
        if verdict.reason == REASON_TARGET_NOT_EXPECTED:
            return Verdict(OUT_OF_SCOPE, REASON_OS_UNLISTED)
        return verdict
    if expected is None:
        return Verdict(UNEXPLAINED, REASON_NO_INTENT)
    return Verdict(OUT_OF_SCOPE, REASON_OS_UNLISTED)
