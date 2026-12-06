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

from . import compare, explain, redact, static, translate
from .store import db

# Calls worth explaining: the ones that change things or reach outside.
EXPLAINED_TOOLS = frozenset({"Bash", "Write", "Edit", "NotebookEdit", "WebFetch"})


def now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _home() -> str:
    return os.path.expanduser("~")


OWN_TOOLS = "mcp__anthouse-explain__"  # this tool's own self-check: explaining it spends a model call on nothing


def wants_explanation(tool: str) -> bool:
    return tool in EXPLAINED_TOOLS or (tool.startswith("mcp__") and not tool.startswith(OWN_TOOLS))


def _record_call(conn: sqlite3.Connection, payload: dict[str, Any], *, explain_status: str) -> dict[str, Any]:
    """Insert the session and call rows if they are not there yet."""
    session_id = str(payload["session_id"])
    cwd = str(payload.get("cwd") or os.getcwd())
    tool = str(payload["tool"])
    masked = redact.mask_tool_input(payload.get("input") or {})
    raw = json.dumps(masked, ensure_ascii=False, sort_keys=True)
    ts = now()
    db.upsert_session(conn, session_id=session_id, cwd=cwd, home=_home(), ts=ts, agent=_agent(payload))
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


def _agent(payload: dict[str, Any]) -> tuple[int, int] | None:
    """The agent's process as (pid, start time), when the caller found it."""
    agent = payload.get("agent")
    if isinstance(agent, (list, tuple)) and len(agent) == 2 and all(isinstance(n, int) for n in agent):
        return (agent[0], agent[1])
    return None


Reading = tuple[list[static.Action], tuple[str, list[str]]]
MAX_KEPT_ACTIONS = 500


def _read(tool: str, tool_input: Any, *, cwd: str, home: str) -> Reading:
    """What an input shows it will do, and the lowest risk that goes with it.

    Never raises. The input is whatever the agent wrote; if some word of it
    cannot be read, the call is still recorded and shown, at the highest
    risk, rather than dropped: an input must not be able to switch this off.
    """
    try:
        actions = static.extract(tool, tool_input, cwd=cwd, home=home)
        return actions, static.risk_floor(tool, tool_input, actions, cwd=cwd, home=home)
    except Exception:  # noqa: BLE001
        return [], ("high", ["unreadable"])


def _keep_floor(conn: sqlite3.Connection, call_id: str, floor: tuple[str, list[str]]) -> None:
    """Store the risk the input itself shows, so the dashboard can say why without any model.

    The first reading stands: it is made from the whole input when the call is asked or seen.
    """
    conn.execute(
        "UPDATE calls SET risk_floor = ?, risk_reasons = ? WHERE call_id = ? AND risk_floor IS NULL",
        (floor[0], json.dumps(floor[1]), call_id),
    )


def _keep_reading(conn: sqlite3.Connection, call_id: str, reading: Reading) -> None:
    actions, (level, reasons) = reading
    kept = {"floor": [level, reasons], "actions": [[a.op, a.target, a.kind] for a in actions[:MAX_KEPT_ACTIONS]]}
    conn.execute(
        "UPDATE calls SET first_reading = ? WHERE call_id = ? AND first_reading IS NULL",
        (json.dumps(kept, ensure_ascii=False), call_id),
    )


def _kept_reading(text: str | None) -> Reading | None:
    try:
        kept = json.loads(text or "")
        level, reasons = kept["floor"]
        actions = [static.Action(str(op), str(target), str(kind)) for op, target, kind in kept["actions"]]
    except (ValueError, TypeError, KeyError):
        return None
    if level not in static.LEVELS or not isinstance(reasons, list):
        return None
    return actions, (level, [str(r) for r in reasons])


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
        actions, floor = _read(tool, payload.get("input") or {}, cwd=cwd, home=_home())
        _keep_floor(conn, str(payload["call_id"]), floor)
        if redact.was_shortened(call["masked"]):
            # The stored copy has lost its end, so it cannot be read again when the explanation
            # arrives. What the whole input showed is kept: targets and reasons, no contents.
            _keep_reading(conn, str(payload["call_id"]), (actions, floor))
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
        SELECT c.call_id, c.tool, c.raw_input_masked, c.first_reading, c.session_id, s.cwd, s.home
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
    # A shortened input is the exception; for it the reading made from the whole input stands,
    # so a long command cannot end up with a lower risk than it was first shown at.
    actions, floor = _kept_reading(row["first_reading"]) or _read(tool, masked, cwd=cwd, home=home)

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
                tokens=_usage(payload.get("usage")),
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


def _usage(usage: Any) -> tuple[int | None, int | None]:
    """(input, output) tokens of a model call as the caller reports them; input counts cached text too."""
    if not isinstance(usage, dict):
        return (None, None)

    def count(*names: str) -> int | None:
        values = [usage.get(n) for n in names]
        numbers = [v for v in values if isinstance(v, int) and not isinstance(v, bool) and v >= 0]
        return sum(numbers) if numbers else None

    return count("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"), count("output_tokens")


# ---- the same explanations in the other language ---------------------------------------


def translate_plan(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """How much of a session's explanations is only in the other language, and what translating it would cost."""
    return {"ok": True, "targets": translate.plan(conn, str(payload["session_id"]))}


def translate_prepare(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Build the next requests for a session's untranslated sentences.

    ``skip`` holds the sentences (by hash) a model already failed to give, so
    they are not asked for again in the same run. Nothing is stored here.
    """
    target = explain.language(payload.get("language"))
    skip = frozenset(str(s) for s in payload.get("skip") or [])
    waiting = translate.pending(conn, str(payload["session_id"]), target, skip)
    requests = []
    for texts in translate.batches(waiting):
        system, prompt = translate.build(texts, target)
        requests.append({"ids": [translate.sha(t) for t in texts], "system": system, "prompt": prompt})
    return {
        "ok": True,
        "language": target,
        "remaining": len(waiting),
        "max_tokens": translate.MAX_OUTPUT_TOKENS,
        "requests": requests,
    }


def translate_store(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Check a model's translations and store the usable ones.

    Only sentences that are in this session's explanations and were asked for
    (``ids``) are accepted; the answer cannot add a translation for anything else.
    """
    target = explain.language(payload.get("language"))
    session_id = str(payload["session_id"])
    asked = [str(i) for i in payload.get("ids") or []]
    by_sha = {translate.sha(t): t for t in translate.pending(conn, session_id, target)}
    # In the order asked, so the answer's numbers line up; a sentence that is no longer waiting
    # (translated meanwhile, or never this session's) leaves a gap that nothing can fill.
    texts = [by_sha.get(i, "") for i in asked]
    pairs = translate.parse(str(payload.get("text") or ""), texts, target)
    model = str(payload.get("model") or "unknown")[:80]
    used = _usage(payload.get("usage"))
    with conn:
        stored = translate.store(conn, target, pairs, model=model, at=now())
        if payload.get("text"):
            conn.execute(
                "INSERT INTO translation_runs (session_id, created_at, language, sentences, model, input_tokens, "
                "output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (session_id, now(), target, stored, model, used[0], used[1]),
            )
    return {
        "ok": True,
        "language": target,
        "stored": stored,
        "failed": [translate.sha(t) for t in texts if t and t not in pairs],
        "remaining": len(by_sha) - stored,
    }


def observe(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    """Record what a finished call did and judge it against its explanation."""
    call_id = str(payload["call_id"])
    tool = str(payload["tool"])
    with conn:
        call = _record_call(
            conn, payload, explain_status="none" if wants_explanation(tool) else "skipped"
        )
        if conn.execute(
            "SELECT 1 FROM observations WHERE call_id = ? AND source = 'hook' LIMIT 1", (call_id,)
        ).fetchone():
            return {"ok": True, "call_id": call_id, "recorded": 0}  # already observed
        cwd, home = call["cwd"], _home()
        success = not payload.get("is_error")
        conn.execute(
            "UPDATE calls SET outcome = ?, duration_ms = ?, ended_at = ? WHERE call_id = ?",
            ("success" if success else "failure", payload.get("duration_ms"), now(), call_id),
        )
        has_intent = conn.execute("SELECT 1 FROM intents WHERE call_id = ?", (call_id,)).fetchone()
        expected = None
        if has_intent:
            expected = [
                compare.Expected(r["path_or_glob"], r["op"])
                for r in conn.execute("SELECT path_or_glob, op FROM intent_targets WHERE call_id = ?", (call_id,))
            ]
        actions, floor = _read(tool, payload.get("input") or {}, cwd=cwd, home=home)
        flags = floor[1]
        _keep_floor(conn, call_id, floor)
        asked = bool(conn.execute("SELECT prompted FROM calls WHERE call_id = ?", (call_id,)).fetchone()[0])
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
        # OS-level rows may already be there for a call that ran for a while.
        _settle_os(conn, call_id, expected, cwd=cwd, home=home, asked=asked)
    return {
        "ok": True,
        "call_id": call_id,
        "recorded": len(actions),
        "out_of_scope": verdicts.count(compare.OUT_OF_SCOPE),
        "unexplained": verdicts.count(compare.UNEXPLAINED),
    }


_CALL_FOR_JUDGING = """
    SELECT c.call_id, c.session_id, c.ts, c.tool, c.raw_input_masked, c.first_reading, c.prompted, c.outcome,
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
        flags = static.risk_floor(tool, masked, actions, cwd=cwd, home=home)[1]
        # What the cut-off end showed is known only if it was kept when the call was asked.
        kept = _kept_reading(call["first_reading"])
        if kept is not None:
            _keep_floor(conn, call["call_id"], kept[1])
    else:
        actions, floor = _read(tool, masked, cwd=cwd, home=home)
        flags = floor[1]
        _keep_floor(conn, call["call_id"], floor)  # for records made before the floor was stored
    conn.execute("DELETE FROM observations WHERE call_id = ? AND source = 'hook'", (call["call_id"],))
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
    _settle_os(conn, call["call_id"], expected, cwd=cwd, home=home, asked=bool(call["prompted"]))
    return len(actions)


def _settle_os(conn: sqlite3.Connection, call_id: str, expected: Any, *, cwd: str, home: str, asked: bool) -> None:
    if conn.execute("SELECT 1 FROM observations WHERE call_id = ? AND source = 'os' LIMIT 1", (call_id,)).fetchone():
        from .oswatch import rules

        rules.settle(conn, call_id, expected, cwd=cwd, home=home, asked=asked)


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
        "translate-plan": translate_plan,
        "translate-prepare": translate_prepare,
        "translate-store": translate_store,
    }
    try:
        if step in ("prepare", "observe") and "agent" not in payload:
            # The hook is a child of the agent: remember which process that is,
            # so OS-level observation knows whose children to follow.
            from .oswatch import procfs

            payload = payload | {"agent": procfs.agent_process()}
        conn = db.connect(db_path or db.default_db_path())
        try:
            return steps[step](conn, payload)
        finally:
            conn.close()
    except Exception as error:  # noqa: BLE001 - a recording failure must never break the agent
        return {"ok": False, "error": type(error).__name__}

