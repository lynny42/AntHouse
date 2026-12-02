"""What a tool call will touch, read straight from its input.

This is the deterministic half of an explanation: it does not depend on any
model, so a prompt-injected explanation cannot talk its way around it. It is
also what hook-level observation records as the "actual action".

It is deliberately conservative and incomplete. A shell command can do things
its text does not show (a script that opens other files); that gap is what
OS-level observation is for.
"""

from __future__ import annotations

import posixpath
import re
import shlex
from dataclasses import dataclass
from urllib.parse import urlsplit

from . import compare, paths

FILE_TOOLS = {"Read": "read", "Write": "write", "Edit": "write", "NotebookEdit": "write"}

_SEPARATORS = {"|", "||", "&&", ";", "&", "|&"}
_REDIRECTS = {">", ">>", "2>", "2>>", "&>", ">|"}
_WRAPPERS = {"sudo", "env", "time", "nice", "nohup", "command", "exec", "xargs", "timeout", "stdbuf"}
_DELETE = {"rm", "rmdir", "unlink", "shred"}
_WRITE = {"cp", "mv", "touch", "mkdir", "tee", "chmod", "chown", "ln", "install", "truncate", "dd", "patch"}
_NETWORK = {"curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "telnet", "ftp"}
_URL = re.compile(r"^[a-z][a-z0-9+.-]*://", re.I)
# Shell words that start a line but run no program worth recording.
_BUILTINS = frozenset(
    "cd echo export set unset source . true false test printf read wait exit return local declare "
    "pwd if then else elif fi for while until do done case esac in function select time { } ! [ [[".split()
)
_COMMAND_NAME = re.compile(r"^[A-Za-z0-9_./+-]+$")
# Programs whose plain-word arguments are file names ("rm build", "cd src").
_TAKES_FILES = frozenset("cd ls cat head tail less more source wc stat file du".split())
_BARE_NAME = re.compile(r"^[A-Za-z0-9_.+-]+$")
_HEREDOC = re.compile(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?(?:\n\s*\2\b|\Z)", re.S)
_ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
# "python -m http.server": the word after -m names a module, not a file. Short
# flags can be bundled in front of it ("-um"), and -m is always the last one.
_PYTHON = re.compile(r"^(python|pypy)\d*(\.\d+)*$")
_MODULE_FLAG = re.compile(r"^-[A-Za-z]*m$")

LEVELS = ("low", "medium", "high")

@dataclass(frozen=True)
class Action:
    op: str  # read | write | delete | exec | network
    target: str  # normalised path, host[:port], or command name
    kind: str  # path | host | command


def _host(url: str) -> str | None:
    try:
        parts = urlsplit(url if _URL.match(url) else f"//{url}")
    except ValueError:
        return None
    if not parts.hostname:
        return None
    port = parts.port or {"https": 443, "http": 80}.get(parts.scheme)
    return f"{parts.hostname}:{port}" if port else parts.hostname


def _looks_like_path(token: str) -> bool:
    if not token or token.startswith("-") or _URL.match(token) or _ASSIGNMENT.match(token):
        return False
    # Expansions, flags with values, package specs, patterns and inline code are not paths.
    if any(c in token for c in "$`(){}<>*?=|^[]\\;,\"'") or any(c.isspace() for c in token):
        return False
    if re.fullmatch(r"v?\d+(\.\d+)*", token):  # a bare number or version
        return False
    if token.startswith(("/", "./", "../", "~/")) or token in (".", "..", "~"):
        return True
    return "/" in token or bool(re.search(r"\.[A-Za-z0-9]{1,8}$", token)) or token.startswith(".")


def _plain(command: str) -> str:
    """Drop here-document bodies and make each line its own command.

    A here-document is data fed to a program (often a whole script); its words
    are not shell words, and reading them as such invents commands and paths.
    """
    command = _HEREDOC.sub(" ", command)
    out, quote = [], ""
    for ch in command:
        if quote:
            quote = "" if ch == quote else quote
        elif ch in "'\"":
            quote = ch
        elif ch == "\n":
            ch = " ; "
        out.append(ch)
    return "".join(out)


def _split_commands(command: str) -> list[list[str]]:
    lexer = shlex.shlex(_plain(command), posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        tokens = list(lexer)
    except ValueError:  # unbalanced quotes: fall back to a plain split
        tokens = command.split()
    commands: list[list[str]] = [[]]
    for token in tokens:
        if token in _SEPARATORS:
            commands.append([])
        else:
            commands[-1].append(token)
    return [c for c in commands if c]


def _bash_actions(command: str, *, cwd: str, home: str) -> list[Action]:
    actions: list[Action] = []

    def path(token: str, op: str) -> None:
        target = paths.normalize(token, cwd=cwd, home=home)
        if not target.startswith(("/dev/", "/proc/self/fd/")):  # /dev/null and friends are not files
            actions.append(Action(op, target, "path"))

    for words in _split_commands(command):
        while words and (_ASSIGNMENT.match(words[0]) or posixpath.basename(words[0]) in _WRAPPERS):
            words = words[1:]
        if not words:
            continue
        name = posixpath.basename(words[0])
        if not _COMMAND_NAME.match(words[0]):
            continue  # not a program name: leftovers of something this reader does not parse
        if name not in _BUILTINS:
            actions.append(Action("exec", name, "command"))
        op = "delete" if name in _DELETE else "write" if name in _WRITE else "read"
        if name == "git" and len(words) > 1 and words[1] in {"push", "pull", "fetch", "clone"}:
            for word in words[2:]:
                if _URL.match(word) and (host := _host(word)):
                    actions.append(Action("network", host, "host"))
        if name == "sed" and any(w == "-i" or w.startswith("-i") for w in words[1:]):
            op = "write"

        takes_files = name in _DELETE or name in _WRITE or name in _TAKES_FILES
        redirect_next = False
        module_next = False
        seen_module = False
        for index, word in enumerate(words[1:], start=1):
            if redirect_next:
                redirect_next = False
                if _looks_like_path(word) or "/" not in word:
                    path(word, "write")
                continue
            if module_next:
                module_next = False
                continue
            if _PYTHON.match(name) and not seen_module and _MODULE_FLAG.match(word):
                # Only the interpreter's own -m: what follows the module belongs to the module.
                module_next = seen_module = True
                continue
            if word in _REDIRECTS:
                redirect_next = True
                continue
            if _URL.match(word):
                if host := _host(word):
                    actions.append(Action("network", host, "host"))
                continue
            if name in _NETWORK and ":" in word and "/" not in word.split(":", 1)[0] and name in {"scp", "rsync"}:
                if host := _host(word.split(":", 1)[0].rsplit("@", 1)[-1]):
                    actions.append(Action("network", host, "host"))
                continue
            if name in {"ssh", "telnet", "nc", "ncat", "ftp", "sftp"} and not word.startswith("-") and index == 1:
                if host := _host(word.rsplit("@", 1)[-1]):
                    actions.append(Action("network", host, "host"))
                continue
            if word.startswith("@") and name == "curl" and _looks_like_path(word[1:]):
                path(word[1:], "read")  # curl -d @file uploads the file
                continue
            if _looks_like_path(word) or (
                takes_files and _BARE_NAME.match(word) and not word.startswith("-") and not word.isdigit()
            ):
                # mv removes its sources; cp only reads them. The last path is the destination.
                is_last = index == len(words) - 1
                if name in {"cp", "mv", "ln", "install"} and not is_last:
                    path(word, "delete" if name == "mv" else "read")
                else:
                    path(word, op)
    return actions


def extract(tool: str, tool_input: object, *, cwd: str, home: str) -> list[Action]:
    """List the actions a tool call's input says it will take, without duplicates."""
    if not isinstance(tool_input, dict):
        return []
    actions: list[Action] = []
    if tool in FILE_TOOLS:
        file_path = tool_input.get("file_path") or tool_input.get("notebook_path")
        if isinstance(file_path, str) and file_path:
            actions.append(Action(FILE_TOOLS[tool], paths.normalize(file_path, cwd=cwd, home=home), "path"))
    elif tool == "Bash":
        command = tool_input.get("command")
        if isinstance(command, str):
            actions = _bash_actions(command, cwd=cwd, home=home)
    elif tool in {"WebFetch", "WebSearch"}:
        url = tool_input.get("url")
        if isinstance(url, str) and (host := _host(url)):
            actions.append(Action("network", host, "host"))
    elif tool in {"Glob", "Grep"}:
        where = tool_input.get("path")
        actions.append(Action("read", paths.normalize(where if isinstance(where, str) and where else ".", cwd=cwd, home=home), "path"))
    return list(dict.fromkeys(actions))


def _raise(level: str, floor: str) -> str:
    return floor if LEVELS.index(floor) > LEVELS.index(level) else level


def risk_floor(tool: str, tool_input: object, actions: list[Action], *, cwd: str, home: str) -> tuple[str, list[str]]:
    """The lowest risk level an explanation may claim, with the reasons.

    Reasons are short codes; the display layer turns them into sentences.
    """
    level, reasons = "low", []

    def flag(floor: str, reason: str) -> None:
        nonlocal level
        level = _raise(level, floor)
        if reason not in reasons:
            reasons.append(reason)

    sensitive = compare.DEFAULT_SENSITIVE + compare.SENSITIVE_ANYWHERE
    for action in actions:
        if action.kind == "path":
            if any(paths.matches(p, action.target, cwd=cwd, home=home) for p in sensitive):
                flag("high", "sensitive_path")
            elif not paths.is_under(action.target, cwd):
                flag("high" if action.op in ("write", "delete") else "medium", "outside_project")
            if action.op == "delete":
                flag("medium", "deletes")
        elif action.kind == "host":
            flag("medium", "network")

    command = tool_input.get("command") if isinstance(tool_input, dict) else None
    if tool == "Bash" and isinstance(command, str):
        names = {a.target for a in actions if a.kind == "command"}
        if re.search(r"(^|[;&|]\s*)sudo\b", command):
            flag("high", "sudo")
        if re.search(r"\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b", command):
            flag("high", "pipe_to_shell")
        if "rm" in names and re.search(r"\brm\b[^;&|]*\s-[A-Za-z]*[rR]", command):
            flag("medium", "recursive_delete")
        if re.search(r"\bgit\b[^;&|]*\bpush\b[^;&|]*(--force\b|-f\b|--force-with-lease\b)", command):
            flag("high", "force_push")
        if "curl" in names and re.search(r"(\s-d\s*@|--data(-binary|-raw)?[= ]@|\s-T\s|\s-F\s)", command):
            flag("high", "uploads_file")
        if names & {"dd", "mkfs", "chmod", "chown"} and re.search(r"\b(dd|mkfs\S*)\b|chmod\s+(-R\s+)?777", command):
            flag("high", "destructive_system")
        if names & {"pip", "pip3", "npm", "pnpm", "yarn", "uv", "cargo", "gem", "apt", "apt-get", "brew"} and re.search(
            r"\b(install|add)\b", command
        ):
            flag("medium", "installs_code")
    return level, reasons
