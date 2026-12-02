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

_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # Private key blocks.
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)", re.S), MASK),
    # Authorization headers: keep the scheme, drop the credential.
    (re.compile(r"(?i)(authorization\s*[:=]\s*(?:bearer|basic|token)\s+)[^\s'\"]+"), rf"\1{MASK}"),
    (re.compile(r"(?i)\b(bearer\s+)[A-Za-z0-9._~+/=-]{12,}"), rf"\1{MASK}"),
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
)


_SHORTENED = re.compile(r"…\(\+\d+ chars\)\Z")


def mask_text(text: str) -> str:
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
