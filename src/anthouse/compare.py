"""Compare a stated intent with an observed action.

The verdict is a deterministic function of the observed action and the
recorded expected targets. The model's explanation never grants anything: it
only supplies the list of targets that the observation is checked against.
"""

from __future__ import annotations

import fnmatch
import posixpath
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
    if not pattern_host or not fnmatch.fnmatchcase(target_host, pattern_host):
        return False
    return not pattern_port or not target_port or pattern_port == target_port


def command_matches(pattern: str, target: str) -> bool:
    words = pattern.split()
    if not words:
        return False
    return fnmatch.fnmatchcase(posixpath.basename(target), posixpath.basename(words[0]))


def target_matches(expected: Expected, obs: Observed, *, cwd: str, home: str) -> bool:
    if obs.kind == "host":
        return expected.op == "network" and host_matches(expected.path_or_glob, obs.target)
    if obs.kind == "command":
        return expected.op == "exec" and command_matches(expected.path_or_glob, obs.target)
    if expected.op == "network":
        return False
    return paths.matches(expected.path_or_glob, obs.target, cwd=cwd, home=home)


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
