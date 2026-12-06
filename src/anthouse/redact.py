"""Masking applied before anything is stored or sent to a model.

Two rules:

* secrets (tokens, keys, passwords) are replaced by ``***``;
* file contents never leave: the fields that carry them are replaced by a
  hash and a size.
"""

from __future__ import annotations

import hashlib
import re
from typing import Any

MASK = "***"
MAX_STRING = 4000

# Tool input fields that hold file contents rather than instructions.
CONTENT_FIELDS = frozenset({"content", "old_string", "new_string", "new_source"})

# Names that say their value is a secret, wherever they turn up: a variable, a
# header, a key of a structured input.
_SECRET_NAME = r"api[_-]?key|secret|token|passwd|password|passphrase|pwd|credential|private[_-]?key|access[_-]?key"
_SECRET_KEY = re.compile(rf"(?i)(?:{_SECRET_NAME}|^auth(?:orization)?$|^cookie$|^pass$|_key$|_pat$)")

_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # Private key blocks.
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)", re.S), MASK),
    # Authorization headers: keep the scheme, drop the credential.
    (re.compile(r"(?i)(authorization\s*[:=]\s*(?:bearer|basic|token)\s+)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{12,}"), rf"\1{MASK}"),
    # The same header with no scheme, and the other headers that carry a login.
    (
        re.compile(r"(?i)\b((?:authorization|cookie|set-cookie|x-[a-z-]*(?:auth|key|token)[a-z-]*)\s*:\s*)(?!(?:bearer|basic|token)\s)[^'\"\n]+"),
        rf"\1{MASK}",
    ),
    # A quoted name with a quoted value, as in a JSON body: "password": "…".
    (
        re.compile(rf"(?i)([\"'][A-Za-z0-9_.-]*(?:{_SECRET_NAME})[A-Za-z0-9_.-]*[\"']\s*:\s*)(\"[^\"]*\"|'[^']*')"),
        rf'\1"{MASK}"',
    ),
    # Variables named the short way: OPENAI_KEY=, GH_PAT=, PASS=.
    (re.compile(r"\b((?:[A-Z0-9_]*_(?:KEY|PAT)|PASS)=)(\"[^\"]*\"|'[^']*'|[^\s'\"&;|]+)"), rf"\1{MASK}"),
    # A login given to a program on its command line.
    (re.compile(r"((?:^|\s)(?:-u|--user|--proxy-user)[= ]+[^\s:'\"]+:)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^|;&\n]*?\s-p)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(\b(?:sshpass|docker\s+login|podman\s+login)\b[^|;&\n]*?\s-p\s+)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(-pass(?:in|out)?\s+pass:)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(?i)(\baws_(?:secret_access_key|session_token)\s+)[^\s'\"]+"), rf"\1{MASK}"),
    # name=value / name: value where the name says it is a secret.
    (
        re.compile(
            r"(?i)\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|passwd|password|pwd|credential)[A-Za-z0-9_.-]*"
            r"\s*[=:]\s*)(\"[^\"]*\"|'[^']*'|[^\s'\"&;|]+)"
        ),
        rf"\1{MASK}",
    ),
    # Command-line password flags.
    (re.compile(r"(?i)(--(?:password|token|secret|api-key)[= ])[^\s'\"]+"), rf"\1{MASK}"),
    # Credentials inside a URL.
    (re.compile(r"(://[^/\s:@]+:)[^@\s/]+(@)"), rf"\1{MASK}\2"),
    # Well-known token shapes.
    (re.compile(r"\bsk-ant-[A-Za-z0-9_-]{8,}"), MASK),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{20,}"), MASK),
    (re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}"), MASK),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}"), MASK),
    (re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"), MASK),
    (re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}"), MASK),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), MASK),
    (re.compile(r"\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}"), MASK),
    (re.compile(r"\bAIza[A-Za-z0-9_-]{30,}"), MASK),
    (re.compile(r"\bnpm_[A-Za-z0-9]{30,}"), MASK),
    (re.compile(r"\bglpat-[A-Za-z0-9_-]{16,}"), MASK),
    (re.compile(r"(https://hooks\.slack\.com/services/)[A-Za-z0-9/_-]+"), rf"\1{MASK}"),
)


_SHORTENED = re.compile(r"…\(\+\d+ chars\)\Z")


def clean(text: str) -> str:
    """The text with nothing in it that cannot be stored or would act on a screen.

    A lone surrogate (what a file name that is not valid UTF-8 turns into)
    cannot be written to the store at all, and one such character must not be
    what stops a record from being kept. Control characters and the ones that
    reorder text can redraw a terminal or disguise what a line says.
    """
    return _UNSAFE.sub("?", text.encode("utf-8", "replace").decode("utf-8"))


_UNSAFE = re.compile("[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufffe\uffff]")


def mask_text(text: str) -> str:
    text = text.encode("utf-8", "replace").decode("utf-8")  # a lone surrogate cannot be stored
    for pattern, replacement in _PATTERNS:
        text = pattern.sub(replacement, text)
    if len(text) > MAX_STRING:
        text = text[:MAX_STRING] + f"…(+{len(text) - MAX_STRING} chars)"
    return text


def was_shortened(masked: Any) -> bool:
    """True when a stored input lost the end of one of its strings to the cap.

    Such an input can still be shown, but it can no longer be read again for
    what the call touched: the end of the command is not there.
    """
    if isinstance(masked, str):
        return bool(_SHORTENED.search(masked))
    if isinstance(masked, dict):
        return any(was_shortened(v) for v in masked.values())
    if isinstance(masked, list):
        return any(was_shortened(v) for v in masked)
    return False


def _digest(value: Any) -> dict[str, Any]:
    raw = value if isinstance(value, str) else repr(value)
    data = raw.encode("utf-8", "replace")
    return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}


def mask_value(value: Any, *, key: str | None = None, depth: int = 0) -> Any:
    if key in CONTENT_FIELDS:
        return _digest(value)
    if key is not None and _SECRET_KEY.search(key) and isinstance(value, (str, int, float)) and not isinstance(value, bool):
        return MASK  # the name says what the value is, whatever it looks like
    if isinstance(value, str):
        return mask_text(value)
    if depth >= 6:
        return _digest(value)
    if isinstance(value, dict):
        return {str(k): mask_value(v, key=str(k), depth=depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [mask_value(v, depth=depth + 1) for v in value[:100]]
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return _digest(value)


def mask_tool_input(tool_input: Any) -> Any:
    """Return a copy of a tool's input that is safe to store and to send."""
    return mask_value(tool_input)
