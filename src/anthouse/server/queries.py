"""Read-only queries that shape audit rows for the dashboard."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from .. import compare, paths

MAX_OBSERVATIONS = 20_000
SUMMARY_CHARS = 140
_SUMMARY_KEYS = ("command", "file_path", "url", "pattern", "query", "path")


def list_sessions(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT s.session_id, s.cwd, s.started_at, s.last_seen_at, s.source,
               (SELECT COUNT(*) FROM calls c WHERE c.session_id = s.session_id) AS calls,
               (SELECT COUNT(*) FROM observations o
                 WHERE o.session_id = s.session_id AND o.verdict = 'out_of_scope') AS out_of_scope,
               (SELECT COUNT(*) FROM observations o
                 WHERE o.session_id = s.session_id AND o.verdict = 'unexplained') AS unexplained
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
        SELECT id, call_id, ts, source, op, target, target_kind, success, verdict, verdict_reason
        FROM observations WHERE session_id = ? ORDER BY ts, id LIMIT ?
        """,
        (session_id, MAX_OBSERVATIONS + 1),
    ).fetchall()
    truncated = len(observation_rows) > MAX_OBSERVATIONS
    observation_rows = observation_rows[:MAX_OBSERVATIONS]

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

    calls = []
    for row in conn.execute(
        """
        SELECT call_id, ts, tool, raw_input_masked, permission_mode, prompted,
               explain_status, outcome, duration_ms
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
                "intent": None
                if intent is None
                else {
                    "headline": intent["headline"],
                    "task": intent["task"],
                    "before": _steps(intent["before_steps"]),
                    "goal": intent["goal"],
                    "action_summary": intent["action_summary"],
                    "enables": intent["enables"],
                    "future_use": intent["future_use"],
                    "risk": intent["risk"],
                    "risk_reason": intent["risk_reason"],
                    "confidence": intent["explainer_confidence"],
                },
                "targets": _targets(
                    target_rows.get(row["call_id"], []),
                    by_call.get(row["call_id"], []),
                    cwd=cwd,
                    home=home,
                ),
            }
        )

    return {
        "session": dict(session),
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
        "call": dict(call) | {"prompted": bool(call["prompted"])},
        "intent": None if intent is None else dict(intent),
    }
