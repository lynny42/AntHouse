"""The three steps around one tool call.

``prepare``       before the call: record it (masked), read what its input
                  shows, and build the request for an explanation.
``store_intent``  when the model has answered: validate, store, and return
                  what to display.
``observe``       after the call ran: record what happened and judge it
                  against the explanation.

``prepare`` and ``store_intent`` take a ``language`` (``ko`` or ``en``, English
when absent): the request to the model, the reasons found without it, and the
plain-text form are written in it. The language is the caller's to carry from
one step to the next; it is not stored.

Each step takes and returns plain JSON-able dicts, so the same code serves the
app's side panel (which calls the model itself) and command hooks.
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import compare, explain, redact, static
from .store import db

# Calls worth explaining: the ones that change things or reach outside.
EXPLAINED_TOOLS = frozenset({"Bash", "Write", "Edit", "NotebookEdit", "WebFetch"})


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _home() -> str:
    return os.path.expanduser("~")


def wants_explanation(tool: str) -> bool:
    return tool in EXPLAINED_TOOLS or tool.startswith("mcp__")


def _record_call(conn: sqlite3.Connection, payload: dict[str, Any], *, explain_status: str) -> dict[str, Any]:
    """Insert the session and call rows if they are not there yet."""
    session_id = str(payload["session_id"])
    cwd = str(payload.get("cwd") or os.getcwd())
    tool = str(payload["tool"])
    masked = redact.mask_tool_input(payload.get("input") or {})
    raw = json.dumps(masked, ensure_ascii=False, sort_keys=True)
    ts = now()
    db.upsert_session(conn, session_id=session_id, cwd=cwd, home=_home(), ts=ts)
    conn.execute(
        """
        INSERT OR IGNORE INTO calls (call_id, session_id, ts, tool, raw_input_masked, input_hash,
                                     permission_mode, prompted, explain_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(payload["call_id"]), session_id, ts, tool, raw,
            hashlib.sha256(raw.encode()).hexdigest(),
            payload.get("permission_mode"), int(bool(payload.get("prompted"))), explain_status,
        ),
    )
    return {"cwd": cwd, "tool": tool, "masked": masked}


def _actions(tool: str, tool_input: Any, cwd: str) -> list[static.Action]:
    return static.extract(tool, tool_input, cwd=cwd, home=_home())


def _history(
    conn: sqlite3.Connection, session_id: str, call_id: str, limit: int = 14, *, language: str
) -> list[str]:
    """What the agent already did in this session, oldest first, one line each.

    Taken from the audit record, so the "what came before" in an explanation
    rests on recorded actions rather than on the agent's own account.
    """
    rows = conn.execute(
        """
        SELECT c.tool, c.raw_input_masked, c.outcome, i.headline
        FROM calls c LEFT JOIN intents i ON i.call_id = c.call_id
        WHERE c.session_id = ? AND c.call_id != ?
        ORDER BY c.ts DESC LIMIT ?
        """,
        (session_id, call_id, limit * 3),
    ).fetchall()
    failed = " " + explain.failed_mark(language)
    lines: list[str] = []
    for row in reversed(rows):
        try:
            what = row["headline"] or _summary(row["tool"], json.loads(row["raw_input_masked"]))
        except ValueError:
            continue
        if what == row["tool"]:  # nothing informative to say about this call
            continue
        line = f"- {row['tool']}: {what[:120]}" + (failed if row["outcome"] == "failure" else "")
        if not lines or lines[-1] != line:
            lines.append(line)
    return lines[-limit:]


def prepare(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Record a call that is about to be put to the person, and build the request."""
    tool = str(payload["tool"])
    language = explain.language(payload.get("language"))
    explainable = wants_explanation(tool)
    with conn:
        call = _record_call(conn, payload | {"prompted": True}, explain_status="none" if explainable else "skipped")
    cwd = call["cwd"]
    # The original input is used for the static read (it is not stored); the
    # model only ever sees the masked copy.
    actions = _actions(tool, payload.get("input") or {}, cwd)
    floor = static.risk_floor(tool, payload.get("input") or {}, actions, cwd=cwd, home=_home())
    assessment = explain.assess(None, actions, floor, cwd=cwd, home=_home(), language=language)
    context = [
        {"role": str(m.get("role", "")), "text": redact.mask_text(str(m.get("text", "")))}
        for m in payload.get("context") or []
        if isinstance(m, dict)
    ]
    system, prompt = explain.build_prompt(
        tool=tool,
        masked_input=call["masked"],
        actions=actions,
        context=context,
        cwd=cwd,
        history=_history(conn, str(payload["session_id"]), str(payload["call_id"]), language=language),
        language=language,
    )
    return {
        "ok": True,
        "call_id": str(payload["call_id"]),
        "explain": explainable,
        "language": language,
        "system": system,
        "prompt": prompt,
        "summary": _summary(tool, call["masked"]),
        "assessment": assessment,
    }


def _summary(tool: str, masked: Any) -> str:
    if isinstance(masked, dict):
        for key in ("command", "file_path", "url", "pattern", "query", "path"):
            if isinstance(masked.get(key), str) and masked[key]:
                return " ".join(masked[key].split())[:200]
    return tool


def _call_row(conn: sqlite3.Connection, call_id: str) -> sqlite3.Row | None:
    return conn.execute(
        """
        SELECT c.call_id, c.tool, c.raw_input_masked, c.session_id, s.cwd, s.home
        FROM calls c JOIN sessions s ON s.session_id = c.session_id WHERE c.call_id = ?
        """,
        (call_id,),
    ).fetchone()


def store_intent(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and store a model's explanation; return what to display."""
    call_id = str(payload["call_id"])
    language = explain.language(payload.get("language"))
    row = _call_row(conn, call_id)
    if row is None:
        return {"ok": False, "error": "unknown call"}
    cwd, home, tool = row["cwd"], row["home"], row["tool"]
    masked = json.loads(row["raw_input_masked"])
    # Recomputed from the stored (masked) input: masking leaves paths and commands in place.
    actions = static.extract(tool, masked, cwd=cwd, home=home)
    floor = static.risk_floor(tool, masked, actions, cwd=cwd, home=home)

    intent, status = None, str(payload.get("status") or "ok")
    if status == "ok":
        try:
            intent = explain.parse_intent(str(payload.get("text") or ""), language)
        except ValueError:
            status = "error"
    if status not in ("ok", "timeout", "error"):
        status = "error"
    assessment = explain.assess(intent, actions, floor, cwd=cwd, home=home, language=language)

    with conn:
        conn.execute("UPDATE calls SET explain_status = ? WHERE call_id = ?", (status, call_id))
        if intent is not None:
            conn.execute("DELETE FROM intent_targets WHERE call_id = ?", (call_id,))
            conn.execute("DELETE FROM intents WHERE call_id = ?", (call_id,))
            db.insert_intent(
                conn,
                call_id=call_id,
                created_at=now(),
                headline=intent["headline"],
                task=intent["task"],
                before_steps=json.dumps(intent["before"], ensure_ascii=False),
                goal=intent["goal"],
                action_summary=intent["action_summary"],
                enables=intent["enables"],
                future_use=intent["future_use"],
                risk=assessment["risk"],
                risk_reason=intent["risk_reason"],
                explainer_model=str(payload.get("model") or "unknown")[:80],
                explainer_confidence=intent["explainer_confidence"],
                targets=[(t["path_or_glob"], t["op"], t["why"]) for t in intent["expected_targets"]],
            )
        # A quick call can finish, and be observed, before its explanation
        # arrives. Judge what was observed again now that there is one.
        if intent is not None:
            done = conn.execute(
                _CALL_FOR_JUDGING + " WHERE c.call_id = ? AND c.outcome IS NOT NULL", (call_id,)
            ).fetchone()
            if done is not None:
                _rederive(conn, done)
    return {
        "ok": True,
        "call_id": call_id,
        "status": status,
        "language": language,
        "intent": intent,
        "assessment": assessment,
        "text": explain.render_text(intent, assessment, language),
    }


def observe(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Record what a finished call did and judge it against its explanation."""
    call_id = str(payload["call_id"])
    tool = str(payload["tool"])
    with conn:
        call = _record_call(
            conn, payload, explain_status="none" if wants_explanation(tool) else "skipped"
        )
        if conn.execute("SELECT 1 FROM observations WHERE call_id = ? LIMIT 1", (call_id,)).fetchone():
            return {"ok": True, "call_id": call_id, "recorded": 0}  # already observed
        cwd, home = call["cwd"], _home()
        success = not payload.get("is_error")
        conn.execute(
            "UPDATE calls SET outcome = ?, duration_ms = ? WHERE call_id = ?",
            ("success" if success else "failure", payload.get("duration_ms"), call_id),
        )
        has_intent = conn.execute("SELECT 1 FROM intents WHERE call_id = ?", (call_id,)).fetchone()
        expected = None
        if has_intent:
            expected = [
                compare.Expected(r["path_or_glob"], r["op"])
                for r in conn.execute("SELECT path_or_glob, op FROM intent_targets WHERE call_id = ?", (call_id,))
            ]
        actions = _actions(tool, payload.get("input") or {}, cwd)
        asked = bool(conn.execute("SELECT prompted FROM calls WHERE call_id = ?", (call_id,)).fetchone()[0])
        flags = static.risk_floor(tool, payload.get("input") or {}, actions, cwd=cwd, home=home)[1]
        ts = now()
        verdicts = []
        for action in actions:
            verdict = compare.judge(
                compare.Observed(action.op, action.target, action.kind),
                expected,
                cwd=cwd,
                home=home,
                asked=asked,
                flags=flags,
            )
            verdicts.append(verdict.verdict)
            db.insert_observation(
                conn,
                session_id=str(payload["session_id"]),
                call_id=call_id,
                ts=ts,
                op=action.op,
                target=action.target,
                target_kind=action.kind,
                verdict=verdict.verdict,
                verdict_reason=verdict.reason,
                success=success,
            )
    return {
        "ok": True,
        "call_id": call_id,
        "recorded": len(actions),
        "out_of_scope": verdicts.count(compare.OUT_OF_SCOPE),
        "unexplained": verdicts.count(compare.UNEXPLAINED),
    }


_CALL_FOR_JUDGING = """
    SELECT c.call_id, c.session_id, c.ts, c.tool, c.raw_input_masked, c.prompted, c.outcome,
           s.cwd, s.home, (SELECT 1 FROM intents i WHERE i.call_id = c.call_id) AS explained
    FROM calls c JOIN sessions s ON s.session_id = c.session_id
"""


def _rederive(conn: sqlite3.Connection, call: sqlite3.Row) -> int:
    """Replace one call's hook-level observations with freshly judged ones.

    The actions are read again from the stored input, unless that input was
    shortened when it was stored. Then the end of the command is gone, reading
    it again would silently drop whatever it did there, and the actions already
    recorded (read from the whole input when the call ran) are kept and only
    judged again.
    """
    try:
        masked = json.loads(call["raw_input_masked"])
    except ValueError:
        return 0
    cwd, home, tool = call["cwd"], call["home"], call["tool"]
    expected = None
    if call["explained"]:
        expected = [
            compare.Expected(r["path_or_glob"], r["op"])
            for r in conn.execute(
                "SELECT path_or_glob, op FROM intent_targets WHERE call_id = ?", (call["call_id"],)
            )
        ]
    recorded = conn.execute(
        "SELECT ts, op, target, target_kind FROM observations WHERE call_id = ? AND source = 'hook' ORDER BY id",
        (call["call_id"],),
    ).fetchall()
    first = min((r["ts"] for r in recorded), default=None)
    if recorded and redact.was_shortened(masked):
        actions = list(dict.fromkeys(static.Action(r["op"], r["target"], r["target_kind"]) for r in recorded))
    else:
        actions = static.extract(tool, masked, cwd=cwd, home=home)
    conn.execute("DELETE FROM observations WHERE call_id = ? AND source = 'hook'", (call["call_id"],))
    flags = static.risk_floor(tool, masked, actions, cwd=cwd, home=home)[1]
    for action in actions:
        verdict = compare.judge(
            compare.Observed(action.op, action.target, action.kind),
            expected,
            cwd=cwd,
            home=home,
            asked=bool(call["prompted"]),
            flags=flags,
        )
        db.insert_observation(
            conn,
            session_id=call["session_id"],
            call_id=call["call_id"],
            ts=first or call["ts"],
            op=action.op,
            target=action.target,
            target_kind=action.kind,
            verdict=verdict.verdict,
            verdict_reason=verdict.reason,
            success=call["outcome"] == "success",
        )
    return len(actions)


def rejudge(conn: sqlite3.Connection) -> dict[str, Any]:
    """Derive every hook-level observation again from the stored calls.

    Observations and verdicts are derived data: when the reading of a call's
    input or the judging rules improve, this brings old records in line.
    """
    calls = conn.execute(
        _CALL_FOR_JUDGING + " WHERE c.outcome IS NOT NULL AND s.source = 'hook'"
    ).fetchall()
    with conn:
        written = sum(_rederive(conn, call) for call in calls)
    return {"ok": True, "calls": len(calls), "observations": written}


def run(step: str, payload: dict[str, Any], db_path: Path | None = None) -> dict[str, Any]:
    """Run one step against the audit store. Never raises: errors come back as data."""
    steps = {
        "prepare": prepare,
        "store-intent": store_intent,
        "observe": observe,
        "rejudge": lambda conn, _payload: rejudge(conn),
    }
    try:
        conn = db.connect(db_path or db.default_db_path())
        try:
            return steps[step](conn, payload)
        finally:
            conn.close()
    except Exception as error:  # noqa: BLE001 - a recording failure must never break the agent
        return {"ok": False, "error": type(error).__name__}

