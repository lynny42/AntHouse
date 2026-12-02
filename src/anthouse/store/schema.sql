-- anthouse audit store, schema version 3.
--
-- Only metadata is stored: paths, operation kinds, timestamps, hashes.
-- File contents and unmasked secrets must never be written here.

CREATE TABLE sessions (
    session_id   TEXT PRIMARY KEY,
    cwd          TEXT NOT NULL,
    home         TEXT NOT NULL,
    started_at   TEXT NOT NULL,                 -- ISO-8601, UTC
    last_seen_at TEXT NOT NULL,
    source       TEXT NOT NULL DEFAULT 'hook' CHECK (source IN ('hook', 'demo'))
);

-- One row per tool call the agent asked for ("request").
CREATE TABLE calls (
    call_id          TEXT PRIMARY KEY,          -- the hook's tool_use_id
    session_id       TEXT NOT NULL REFERENCES sessions(session_id),
    ts               TEXT NOT NULL,
    tool             TEXT NOT NULL,
    raw_input_masked TEXT NOT NULL,             -- secrets masked, file contents replaced by hash+size
    input_hash       TEXT NOT NULL,
    permission_mode  TEXT,
    prompted         INTEGER NOT NULL DEFAULT 0, -- 1 when a permission prompt was shown
    explain_status   TEXT NOT NULL DEFAULT 'none'
                     CHECK (explain_status IN ('ok', 'timeout', 'error', 'skipped', 'none')),
    outcome          TEXT CHECK (outcome IN ('success', 'failure')),
    duration_ms      INTEGER
);
CREATE INDEX calls_session_ts ON calls(session_id, ts);

-- The model-written explanation of a call ("stated intent"). Advisory only.
CREATE TABLE intents (
    call_id              TEXT PRIMARY KEY REFERENCES calls(call_id),
    created_at           TEXT NOT NULL,
    headline             TEXT NOT NULL DEFAULT '',  -- what the call does, in one short line
    task                 TEXT NOT NULL DEFAULT '',  -- the overall job the call belongs to
    before_steps         TEXT NOT NULL DEFAULT '[]', -- JSON list: what was done before, in order
    goal                 TEXT NOT NULL,
    action_summary       TEXT NOT NULL,
    enables              TEXT NOT NULL DEFAULT '',  -- what granting the call makes possible
    future_use           TEXT NOT NULL DEFAULT '',
    risk                 TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
    risk_reason          TEXT NOT NULL DEFAULT '',
    explainer_model      TEXT NOT NULL,
    explainer_confidence TEXT NOT NULL CHECK (explainer_confidence IN ('low', 'medium', 'high'))
);

CREATE TABLE intent_targets (
    id           INTEGER PRIMARY KEY,
    call_id      TEXT NOT NULL REFERENCES calls(call_id),
    path_or_glob TEXT NOT NULL,
    op           TEXT NOT NULL CHECK (op IN ('read', 'write', 'delete', 'exec', 'network')),
    why          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX intent_targets_call ON intent_targets(call_id);

-- What was actually observed ("actual action"). The verdict is always derived
-- from these rows, never from the explanation alone.
CREATE TABLE observations (
    id             INTEGER PRIMARY KEY,
    session_id     TEXT NOT NULL REFERENCES sessions(session_id),
    call_id        TEXT REFERENCES calls(call_id),  -- NULL for OS-level events not tied to a call
    ts             TEXT NOT NULL,
    source         TEXT NOT NULL DEFAULT 'hook' CHECK (source IN ('hook', 'os')),
    op             TEXT NOT NULL CHECK (op IN ('read', 'write', 'delete', 'exec', 'network')),
    target         TEXT NOT NULL,               -- absolute path, host[:port], or command name
    target_kind    TEXT NOT NULL CHECK (target_kind IN ('path', 'host', 'command')),
    pid            INTEGER,
    success        INTEGER NOT NULL DEFAULT 1,
    verdict        TEXT NOT NULL CHECK (verdict IN ('in_scope', 'out_of_scope', 'unexplained')),
    verdict_reason TEXT NOT NULL
);
CREATE INDEX observations_session_ts ON observations(session_id, ts);
CREATE INDEX observations_call ON observations(call_id);
