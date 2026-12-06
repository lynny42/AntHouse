"""SQLite access for the audit store.

Writers (hooks, the demo seeder) open the database read-write; the dashboard
opens it read-only. Every statement uses bound parameters.
"""

from __future__ import annotations

import os
import sqlite3
from importlib import resources
from pathlib import Path
from urllib.parse import quote

SCHEMA_VERSION = 7

# Steps that bring an older store up to date, keyed by the version they start from.
_UPGRADES = {
    1: ("ALTER TABLE intents ADD COLUMN headline TEXT NOT NULL DEFAULT ''",),
    2: (
        "ALTER TABLE intents ADD COLUMN task TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE intents ADD COLUMN before_steps TEXT NOT NULL DEFAULT '[]'",
    ),
    3: (
        "ALTER TABLE sessions ADD COLUMN agent_pid INTEGER",
        "ALTER TABLE sessions ADD COLUMN agent_start INTEGER",
        "ALTER TABLE calls ADD COLUMN ended_at TEXT",
        "ALTER TABLE observations ADD COLUMN platform TEXT NOT NULL DEFAULT ''",
        "ALTER TABLE observations ADD COLUMN detail TEXT NOT NULL DEFAULT ''",
    ),
    4: ("ALTER TABLE calls ADD COLUMN first_reading TEXT",),
    5: (
        "ALTER TABLE calls ADD COLUMN risk_floor TEXT",
        "ALTER TABLE calls ADD COLUMN risk_reasons TEXT",
    ),
    6: (
        "ALTER TABLE intents ADD COLUMN input_tokens INTEGER",
        "ALTER TABLE intents ADD COLUMN output_tokens INTEGER",
        """CREATE TABLE translations (
            source_sha TEXT NOT NULL, language TEXT NOT NULL CHECK (language IN ('ko', 'en')),
            text TEXT NOT NULL, model TEXT NOT NULL, created_at TEXT NOT NULL,
            PRIMARY KEY (source_sha, language))""",
        """CREATE TABLE translation_runs (
            id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, created_at TEXT NOT NULL,
            language TEXT NOT NULL, sentences INTEGER NOT NULL, model TEXT NOT NULL,
            input_tokens INTEGER, output_tokens INTEGER)""",
    ),
}


def default_db_path() -> Path:
    override = os.environ.get("ANTHOUSE_DB")
    if override:
        return Path(override).expanduser()
    data_home = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(data_home) / "anthouse" / "audit.db"


def connect(path: Path) -> sqlite3.Connection:
    """Open the store read-write, creating it (owner-only) if needed."""
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Create the file ourselves so it is never world-readable, even briefly.
    os.close(os.open(path, os.O_CREAT | os.O_RDWR, 0o600))
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    _migrate(conn)
    return conn


def connect_readonly(path: Path) -> sqlite3.Connection:
    """Open an existing store without the ability to change it.

    The dashboard opens one of these per request and may close it from a
    different worker thread than the one that opened it; that is safe because
    no two threads ever use the same connection at once.
    """
    uri = f"file:{quote(str(Path(path).resolve()))}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON")
    return conn


def _migrate(conn: sqlite3.Connection) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version == SCHEMA_VERSION:
        return
    if version != 0:
        if version > SCHEMA_VERSION or any(v not in _UPGRADES for v in range(version, SCHEMA_VERSION)):
            raise RuntimeError(
                f"audit store has schema version {version}, this build expects {SCHEMA_VERSION}"
            )
        with conn:
            for step in range(version, SCHEMA_VERSION):
                for statement in _UPGRADES[step]:
                    conn.execute(statement)
            conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        return
    schema = resources.files("anthouse.store").joinpath("schema.sql").read_text(encoding="utf-8")
    with conn:
        conn.executescript(schema)
        conn.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def upsert_session(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    cwd: str,
    home: str,
    ts: str,
    source: str = "hook",
    agent: tuple[int, int] | None = None,
) -> None:
    """``agent`` is the (pid, start time) of the agent's process when the caller knows it."""
    pid, start = agent or (None, None)
    conn.execute(
        """
        INSERT INTO sessions (session_id, cwd, home, started_at, last_seen_at, source, agent_pid, agent_start)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
            last_seen_at = excluded.last_seen_at,
            agent_pid = COALESCE(excluded.agent_pid, sessions.agent_pid),
            agent_start = COALESCE(excluded.agent_start, sessions.agent_start)
        """,
        (session_id, cwd, home, ts, ts, source, pid, start),
    )


def insert_call(
    conn: sqlite3.Connection,
    *,
    call_id: str,
    session_id: str,
    ts: str,
    tool: str,
    raw_input_masked: str,
    input_hash: str,
    permission_mode: str | None = None,
    prompted: bool = False,
    explain_status: str = "none",
    outcome: str | None = None,
    duration_ms: int | None = None,
) -> None:
    conn.execute(
        """
        INSERT INTO calls (call_id, session_id, ts, tool, raw_input_masked, input_hash,
                           permission_mode, prompted, explain_status, outcome, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            call_id, session_id, ts, tool, raw_input_masked, input_hash,
            permission_mode, int(prompted), explain_status, outcome, duration_ms,
        ),
    )


def insert_intent(
    conn: sqlite3.Connection,
    *,
    call_id: str,
    created_at: str,
    goal: str,
    action_summary: str,
    future_use: str,
    enables: str = "",
    headline: str = "",
    task: str = "",
    before_steps: str = "[]",
    risk: str,
    risk_reason: str,
    explainer_model: str,
    explainer_confidence: str,
    targets: list[tuple[str, str, str]],
    tokens: tuple[int | None, int | None] = (None, None),
) -> None:
    """Store an explanation. ``targets`` is a list of (path_or_glob, op, why).

    ``tokens`` is what writing it cost, (input, output), when the caller was told.
    """
    conn.execute(
        """
        INSERT INTO intents (call_id, created_at, headline, task, before_steps, goal, action_summary,
                             enables, future_use, risk, risk_reason, explainer_model,
                             explainer_confidence, input_tokens, output_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            call_id, created_at, headline, task, before_steps, goal, action_summary, enables, future_use, risk,
            risk_reason, explainer_model, explainer_confidence, tokens[0], tokens[1],
        ),
    )
    conn.executemany(
        "INSERT INTO intent_targets (call_id, path_or_glob, op, why) VALUES (?, ?, ?, ?)",
        [(call_id, pattern, op, why) for pattern, op, why in targets],
    )


def insert_observation(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    call_id: str | None,
    ts: str,
    op: str,
    target: str,
    target_kind: str,
    verdict: str,
    verdict_reason: str,
    source: str = "hook",
    pid: int | None = None,
    success: bool = True,
    platform: str = "",
    detail: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO observations (session_id, call_id, ts, source, op, target, target_kind,
                                  pid, success, verdict, verdict_reason, platform, detail)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            session_id, call_id, ts, source, op, target, target_kind,
            pid, int(success), verdict, verdict_reason, platform, detail,
        ),
    )
