-- anthouse audit store, schema version 4.
--
-- Only metadata is stored: paths, operation kinds, timestamps, hashes.
-- File contents and unmasked secrets must never be written here.

CREATE TABLE sessions (
    session_id   TEXT PRIMARY KEY,
    cwd          TEXT NOT NULL,
    home         TEXT NOT NULL,
    started_at   TEXT NOT NULL,                 -- ISO-8601, UTC
    last_seen_at TEXT NOT NULL,
    source       TEXT NOT NULL DEFAULT 'hook' CHECK (source IN ('hook', 'demo')),
    -- The agent's own process, as last seen by a hook: OS-level observation
    -- follows what this process starts. The start time guards against a reused pid.
    agent_pid    INTEGER,
    agent_start  INTEGER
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
    duration_ms      INTEGER,
    ended_at         TEXT,                      -- when the call was seen to finish
    first_reading    TEXT,                      -- what the whole input showed (targets and risk floor, no
                                                -- contents), kept only when the stored input was shortened
    risk_floor       TEXT,                      -- low | medium | high: the risk the input itself shows, no model
    risk_reasons     TEXT                       -- JSON list of reason codes for that level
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
    explainer_confidence TEXT NOT NULL CHECK (explainer_confidence IN ('low', 'medium', 'high')),
    input_tokens         INTEGER,                   -- what writing it cost, when the caller was told
    output_tokens        INTEGER
);

-- A stored sentence of an explanation in the other language, by the hash of the sentence it
-- translates. Read-only text for the dashboard: no verdict, target or risk level comes from here.
CREATE TABLE translations (
    source_sha TEXT NOT NULL,
    language   TEXT NOT NULL CHECK (language IN ('ko', 'en')),
    text       TEXT NOT NULL,
    model      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (source_sha, language)
);

-- One row per answered translation request: what it was for and what it cost.
CREATE TABLE translation_runs (
    id            INTEGER PRIMARY KEY,
    session_id    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    language      TEXT NOT NULL,
    sentences     INTEGER NOT NULL,
    model         TEXT NOT NULL,
    input_tokens  INTEGER,
    output_tokens INTEGER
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
    verdict_reason TEXT NOT NULL,
    platform       TEXT NOT NULL DEFAULT '',    -- for OS-level rows: 'linux' or 'windows'
    detail         TEXT NOT NULL DEFAULT ''     -- for OS-level rows: the started program's arguments, masked
);
CREATE INDEX observations_session_ts ON observations(session_id, ts);
CREATE INDEX observations_call ON observations(call_id);
