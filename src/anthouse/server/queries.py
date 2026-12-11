"""Read-only queries that shape audit rows for the dashboard."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from .. import compare, paths, translate

MAX_OBSERVATIONS = 20_000
_NOT_SENT = frozenset({"first_reading", "risk_floor", "risk_reasons"})  # kept readings; the session payload carries the floor
SUMMARY_CHARS = 140
_SUMMARY_KEYS = ("command", "file_path", "url", "pattern", "query", "path")


def list_sessions(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Every session, newest first, with how many of its requests need a look.

    The counts are requests, as on the at-a-glance page: ``out_of_scope`` is the
    requests with an action outside their explanation, ``unexplained`` the
    requests whose only flagged actions had no explanation.
    """
    rows = conn.execute(
        """
        SELECT s.session_id, s.cwd, s.started_at, s.last_seen_at, s.source,
               (SELECT COUNT(*) FROM calls c WHERE c.session_id = s.session_id) AS calls,
               (SELECT COUNT(DISTINCT o.call_id) FROM observations o
                 WHERE o.session_id = s.session_id AND o.verdict = 'out_of_scope') AS out_of_scope,
               (SELECT COUNT(DISTINCT o.call_id) FROM observations o
                 WHERE o.session_id = s.session_id AND o.verdict = 'unexplained'
                   AND NOT EXISTS (SELECT 1 FROM observations x
                                    WHERE x.call_id = o.call_id AND x.verdict = 'out_of_scope')) AS unexplained
        FROM sessions s
        ORDER BY s.last_seen_at DESC
        """
    ).fetchall()
    return [dict(row) for row in rows]


def _summary(raw_input_masked: str, cwd: str) -> str:
    """One line that says what the call was about: the command, file or URL."""
    text = raw_input_masked
    try:
        data = json.loads(raw_input_masked)
    except ValueError:
        data = None
    if isinstance(data, dict):
        for key in _SUMMARY_KEYS:
            value = data.get(key)
            if isinstance(value, str) and value:
                text = value
                if key == "file_path" and paths.is_under(value, cwd) and value != cwd:
                    text = value[len(cwd.rstrip("/")) + 1 :]
                break
    # A command can carry a whole script; its first line says what it is.
    lines = [line.strip() for line in text.strip().splitlines() if line.strip()]
    text = " ".join((lines[0] if lines else "").split()) + (" …" if len(lines) > 1 else "")
    return text if len(text) <= SUMMARY_CHARS else text[: SUMMARY_CHARS - 1] + "…"


def _floor(level: str | None, reasons: str | None) -> dict[str, Any] | None:
    if level not in ("low", "medium", "high"):
        return None
    try:
        codes = json.loads(reasons or "[]")
    except ValueError:
        codes = []
    return {"level": level, "reasons": [str(code) for code in codes] if isinstance(codes, list) else []}


_SENTENCES = ("headline", "task", "goal", "action_summary", "enables", "future_use", "risk_reason")


def _intent(intent: sqlite3.Row, readers: dict[str, Any], untranslated: dict[str, int]) -> dict[str, Any]:
    """An explanation as it was written, with what is on record of it in the other language.

    ``alt[language]`` holds only the sentences that differ when read in that
    language, and ``missing`` when some sentence has no translation yet. The
    risk level and the confidence are codes, not sentences, and are never
    taken from a translation.
    """
    own = {field: intent[field] for field in _SENTENCES}
    own["before"] = _steps(intent["before_steps"])
    alt: dict[str, dict[str, Any]] = {}
    for language, read in readers.items():
        other: dict[str, Any] = {}
        states = set()
        for field in _SENTENCES:
            text, state = read(own[field])
            states.add(state)
            if state == "translated":
                other[field] = text
        before = [read(step) for step in own["before"]]
        states.update(state for _, state in before)
        if any(state == "translated" for _, state in before):
            other["before"] = [text for text, _ in before]
        if "missing" in states:
            other["missing"] = True
            untranslated[language] += 1
        if other:
            alt[language] = other
    return own | {
        "risk": intent["risk"],
        "confidence": intent["explainer_confidence"],
        "language": translate.language_of(" ".join((own["headline"], own["goal"]))),
        "alt": alt,
    }


def _steps(raw: str) -> list[str]:
    try:
        steps = json.loads(raw)
    except ValueError:
        return []
    return [str(step) for step in steps][:6] if isinstance(steps, list) else []


def _targets(
    rows: list[sqlite3.Row],
    observed: list[sqlite3.Row],
    *,
    cwd: str,
    home: str,
    readers: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Expected targets, each marked with whether anything actually touched it."""
    out = []
    for row in rows:
        expected = compare.Expected(row["path_or_glob"], row["op"])
        touched = any(
            compare.target_matches(
                expected,
                compare.Observed(o["op"], o["target"], o["target_kind"]),
                cwd=cwd,
                home=home,
            )
            for o in observed
        )
        item: dict[str, Any] = {
            "path_or_glob": row["path_or_glob"],
            "op": row["op"],
            "why": row["why"],
            "touched": touched,
            "root": None,
            "rel": None,
        }
        # The reason given for a target is a sentence, and may be on record in the other language.
        why_alt = {
            language: text
            for language, read in (readers or {}).items()
            for text, state in [read(row["why"] or "")]
            if state == "translated"
        }
        if why_alt:
            item["why_alt"] = why_alt
        # A concrete (non-glob) path can be placed in the path tree even when
        # nothing touched it, so the tree can show "expected but not accessed".
        if row["op"] not in ("network", "exec") and not paths.has_glob(row["path_or_glob"]):
            norm = paths.normalize(row["path_or_glob"], cwd=cwd, home=home)
            item["root"], item["rel"] = paths.locate(norm, "path", cwd=cwd, home=home)
        out.append(item)
    return out


def session_events(conn: sqlite3.Connection, session_id: str) -> dict[str, Any] | None:
    session = conn.execute(
        "SELECT * FROM sessions WHERE session_id = ?", (session_id,)
    ).fetchone()
    if session is None:
        return None
    cwd, home = session["cwd"], session["home"]

    observation_rows = conn.execute(
        """
        SELECT id, call_id, ts, source, op, target, target_kind, success, verdict, verdict_reason,
               platform, detail
        FROM observations WHERE session_id = ? ORDER BY (verdict = 'in_scope'), ts, id LIMIT ?
        """,
        (session_id, MAX_OBSERVATIONS + 1),
    ).fetchall()
    truncated = len(observation_rows) > MAX_OBSERVATIONS
    # When there are more rows than are sent, the ones that need a look are never the ones left
    # out: a flood of ordinary actions cannot push them off the page.
    observation_rows = sorted(observation_rows[:MAX_OBSERVATIONS], key=lambda row: (row["ts"], row["id"]))

    by_call: dict[str, list[sqlite3.Row]] = {}
    observations = []
    for row in observation_rows:
        if row["call_id"] is not None:
            by_call.setdefault(row["call_id"], []).append(row)
        root, rel = paths.locate(row["target"], row["target_kind"], cwd=cwd, home=home)
        observations.append(
            {
                "id": row["id"],
                "call_id": row["call_id"],
                "ts": row["ts"],
                "source": row["source"],
                "op": row["op"],
                "target": row["target"],
                "kind": row["target_kind"],
                "success": bool(row["success"]),
                "verdict": row["verdict"],
                "reason": row["verdict_reason"],
                # Set on rows seen at OS level: which side saw it, and the started program's arguments.
                "platform": row["platform"],
                "detail": row["detail"],
                "root": root,
                "rel": rel,
            }
        )

    intents = {
        row["call_id"]: row
        for row in conn.execute(
            """
            SELECT i.call_id, i.headline, i.task, i.before_steps, i.goal, i.action_summary, i.enables,
                   i.future_use, i.risk, i.risk_reason, i.explainer_confidence
            FROM intents i JOIN calls c ON c.call_id = i.call_id WHERE c.session_id = ?
            """,
            (session_id,),
        )
    }
    target_rows: dict[str, list[sqlite3.Row]] = {}
    for row in conn.execute(
        """
        SELECT t.call_id, t.path_or_glob, t.op, t.why
        FROM intent_targets t JOIN calls c ON c.call_id = t.call_id
        WHERE c.session_id = ? ORDER BY t.id
        """,
        (session_id,),
    ):
        target_rows.setdefault(row["call_id"], []).append(row)

    # A sentence written in one language is sent with its stored translation into the other, when
    # there is one, so the page can be read in either without asking again.
    readers = {language: translate.reader(conn, language) for language in translate.LANGUAGES}
    untranslated = dict.fromkeys(translate.LANGUAGES, 0)

    calls = []
    for row in conn.execute(
        """
        SELECT call_id, ts, tool, raw_input_masked, permission_mode, prompted,
               explain_status, outcome, duration_ms, risk_floor, risk_reasons
        FROM calls WHERE session_id = ? ORDER BY ts, call_id
        """,
        (session_id,),
    ):
        intent = intents.get(row["call_id"])
        calls.append(
            {
                "call_id": row["call_id"],
                "ts": row["ts"],
                "tool": row["tool"],
                "summary": _summary(row["raw_input_masked"], cwd),
                "permission_mode": row["permission_mode"],
                "prompted": bool(row["prompted"]),
                "explain_status": row["explain_status"],
                "outcome": row["outcome"],
                "duration_ms": row["duration_ms"],
                # What the input itself shows, read without a model: the level and the reason codes.
                "floor": _floor(row["risk_floor"], row["risk_reasons"]),
                "intent": None if intent is None else _intent(intent, readers, untranslated),
                "targets": _targets(
                    target_rows.get(row["call_id"], []),
                    by_call.get(row["call_id"], []),
                    cwd=cwd,
                    home=home,
                    readers=readers,
                ),
            }
        )

    return {
        "session": dict(session),
        # How many explanations have a sentence that is only in the other language, per language read in.
        "untranslated": untranslated,
        "calls": calls,
        "observations": observations,
        "truncated": truncated,
    }


def call_detail(conn: sqlite3.Connection, call_id: str) -> dict[str, Any] | None:
    call = conn.execute("SELECT * FROM calls WHERE call_id = ?", (call_id,)).fetchone()
    if call is None:
        return None
    intent = conn.execute("SELECT * FROM intents WHERE call_id = ?", (call_id,)).fetchone()
    return {
        "call": {k: call[k] for k in call.keys() if k not in _NOT_SENT} | {"prompted": bool(call["prompted"])},
        "intent": None if intent is None else dict(intent),
    }
