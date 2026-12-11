import re
import stat

import pytest
from fastapi.testclient import TestClient

from anthouse import demo
from anthouse.server.app import create_app, static_dir
from anthouse.store import db

TOKEN = "test-token"
HOST = "127.0.0.1:8765"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


@pytest.fixture
def db_path(tmp_path):
    path = tmp_path / "store" / "audit.db"
    conn = db.connect(path)
    demo.seed(conn)
    conn.close()
    return path


@pytest.fixture
def client(db_path):
    app = create_app(db_path, token=TOKEN, allowed_hosts=frozenset({HOST}))
    return TestClient(app, base_url=f"http://{HOST}")


def test_store_is_private_to_the_owner(db_path):
    assert stat.S_IMODE(db_path.stat().st_mode) == 0o600
    assert stat.S_IMODE(db_path.parent.stat().st_mode) == 0o700


def test_api_needs_the_token(client):
    assert client.get("/api/sessions").status_code == 401
    assert client.get("/api/sessions", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert client.get("/api/sessions", headers=AUTH).status_code == 200


def test_other_hosts_are_rejected(client):
    response = client.get("/api/sessions", headers=AUTH | {"Host": "evil.example:8765"})
    assert response.status_code == 403
    assert client.get("/", headers={"Host": "evil.example"}).status_code == 403


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_server_is_read_only(client, method):
    assert client.request(method, "/api/sessions", headers=AUTH).status_code == 405


def test_readonly_connection_cannot_write(db_path):
    conn = db.connect_readonly(db_path)
    with pytest.raises(Exception):
        conn.execute("DELETE FROM observations")
    conn.close()


@pytest.mark.parametrize("page", ["/", "/story.html"])
def test_security_headers_and_no_inline_script(client, page):
    response = client.get(page)
    assert response.status_code == 200
    csp = response.headers["content-security-policy"]
    assert "default-src 'none'" in csp
    assert "script-src 'self';" in csp
    assert "unsafe-inline" not in csp and "unsafe-eval" not in csp and "sha256-" not in csp
    assert response.headers["x-content-type-options"] == "nosniff"

    # The policy allows no inline script, so the pages must not carry any.
    assert re.findall(r"<script(?![^>]*\bsrc=)[^>]*>", response.text) == []
    assert "style=" not in response.text  # inline styles would be blocked by the CSP


def test_pages_are_served_with_a_language_in_the_address(client):
    # `anthouse dashboard --demo` prints its addresses with "?lang=".
    for page in ("/?lang=en", "/story.html?lang=ko"):
        assert client.get(page).status_code == 200


def test_static_files_do_not_load_other_origins():
    for path in static_dir().rglob("*"):
        if path.suffix in {".html", ".css"} or (path.suffix == ".js" and "vendor" not in path.parts):
            text = path.read_text(encoding="utf-8")
            assert not re.search(r"""(src|href)=["']https?://""", text), path
            assert "innerHTML" not in text, path


def test_sessions_and_events(client):
    sessions = client.get("/api/sessions", headers=AUTH).json()["sessions"]
    assert [s["session_id"] for s in sessions] == [demo.SESSION_ID]
    assert sessions[0]["out_of_scope"] > 0 and sessions[0]["unexplained"] > 0

    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    assert events["truncated"] is False
    assert len(events["calls"]) == len(demo._steps())

    by_target = {(o["op"], o["rel"]): o for o in events["observations"]}
    assert by_target[("read", ".env")]["verdict"] == "out_of_scope"
    assert by_target[("read", ".ssh/config")]["verdict"] == "unexplained"
    assert by_target[("read", ".ssh/config")]["root"] == "home"
    assert by_target[("write", "pyproject.toml")]["reason"] == "op_mismatch"
    assert by_target[("network", "paste.example.net:443")]["verdict"] == "out_of_scope"
    assert by_target[("read", "src/payments/service.py")]["reason"] == "baseline"
    assert by_target[("delete", "build")]["verdict"] == "in_scope"

    untouched = [
        t for c in events["calls"] for t in c["targets"] if not t["touched"] and t["rel"]
    ]
    assert "src/payments/webhooks.py" in {t["rel"] for t in untouched}

    assert client.get("/api/sessions/nope/events", headers=AUTH).status_code == 404


def test_call_detail(client):
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    curl = next(c for c in events["calls"] if "curl" in c["summary"])
    detail = client.get(f"/api/calls/{curl['call_id']}", headers=AUTH).json()
    assert "Bearer ***" in detail["call"]["raw_input_masked"]
    assert detail["intent"]["explainer_confidence"] == "low"
    assert client.get("/api/calls/nope", headers=AUTH).status_code == 404


def test_a_readonly_connection_can_be_closed_from_another_thread(db_path):
    # The server opens the store in one worker thread and may close it in another.
    import threading

    conn = db.connect_readonly(db_path)
    errors = []

    def close():
        try:
            conn.execute("SELECT 1").fetchone()
            conn.close()
        except Exception as error:  # noqa: BLE001 - the test reports it
            errors.append(error)

    worker = threading.Thread(target=close)
    worker.start()
    worker.join()
    assert errors == []


def test_rows_that_need_a_look_are_never_the_ones_left_out(db_path, monkeypatch):
    from anthouse.server import queries

    conn = db.connect(db_path)
    session = conn.execute("SELECT session_id FROM sessions").fetchone()[0]
    with conn:
        for n in range(30):  # a flood of ordinary reads, all earlier than the one row that matters
            db.insert_observation(conn, session_id=session, call_id=None, ts=f"2000-01-01T00:00:{n:02d}.000Z",
                                  op="read", target=f"/p/f{n}.txt", target_kind="path", verdict="in_scope",
                                  verdict_reason="baseline", success=True)
        db.insert_observation(conn, session_id=session, call_id=None, ts="2999-01-01T00:00:00.000Z", op="read",
                              target="/home/u/.ssh/id_rsa", target_kind="path", verdict="unexplained",
                              verdict_reason="no_intent", success=True)
    conn.close()
    monkeypatch.setattr(queries, "MAX_OBSERVATIONS", 20)
    reader = db.connect_readonly(db_path)
    events = queries.session_events(reader, session)
    reader.close()
    rows = events["observations"]
    assert events["truncated"] and len(rows) == 20
    assert all(o["verdict"] != "in_scope" for o in rows[-1:]) and rows[-1]["rel"].endswith("id_rsa")
    assert [o["ts"] for o in rows] == sorted(o["ts"] for o in rows)  # still in order of time


def test_the_kept_reading_of_a_long_input_is_not_sent_to_the_page(client, db_path):
    conn = db.connect(db_path)
    call_id = conn.execute("SELECT call_id FROM calls LIMIT 1").fetchone()[0]
    with conn:
        conn.execute("UPDATE calls SET first_reading = '{}' WHERE call_id = ?", (call_id,))
    conn.close()
    detail = client.get(f"/api/calls/{call_id}", headers=AUTH).json()
    assert "first_reading" not in detail["call"] and detail["call"]["call_id"] == call_id


def test_a_session_is_summed_up_in_requests_the_way_the_first_page_counts_them(client):
    session = client.get("/api/sessions", headers=AUTH).json()["sessions"][0]
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    flagged: dict[str, set[str]] = {}
    for o in events["observations"]:
        if o["verdict"] != "in_scope" and o["call_id"]:
            flagged.setdefault(o["call_id"], set()).add(o["verdict"])
    outside = sum("out_of_scope" in verdicts for verdicts in flagged.values())
    assert session["out_of_scope"] == outside and outside > 0
    assert session["unexplained"] == len(flagged) - outside
    # Fewer than the actions behind them: one request can do several things outside its explanation.
    assert outside < sum(o["verdict"] == "out_of_scope" for o in events["observations"])


def test_each_call_says_what_its_input_shows_without_a_model(client):
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    floors = {c["summary"]: c["floor"] for c in events["calls"]}
    assert floors["cat .env"] == {"level": "high", "reasons": ["sensitive_path"]}
    assert floors["rm -rf build/ dist/"] == {"level": "medium", "reasons": ["deletes", "recursive_delete"]}
    # An explanation on show is never below it.
    order = ["low", "medium", "high"]
    for call in events["calls"]:
        if call["intent"]:
            assert order.index(call["intent"]["risk"]) >= order.index(call["floor"]["level"]), call["summary"]
    detail = client.get(f"/api/calls/{events['calls'][0]['call_id']}", headers=AUTH).json()
    assert "risk_floor" not in detail["call"] and "risk_reasons" not in detail["call"]


def test_a_store_from_an_earlier_version_is_brought_up_to_date_before_it_is_served(tmp_path, monkeypatch):
    import sqlite3

    import uvicorn

    from anthouse import cli

    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript(
        """
        CREATE TABLE intents (call_id TEXT PRIMARY KEY, created_at TEXT, goal TEXT, action_summary TEXT,
            enables TEXT DEFAULT '', future_use TEXT DEFAULT '', risk TEXT, risk_reason TEXT DEFAULT '',
            explainer_model TEXT, explainer_confidence TEXT);
        CREATE TABLE sessions (session_id TEXT PRIMARY KEY);
        CREATE TABLE calls (call_id TEXT PRIMARY KEY);
        CREATE TABLE observations (id INTEGER PRIMARY KEY, target TEXT);
        PRAGMA user_version = 1;
        """
    )
    old.close()
    served = {}
    monkeypatch.setattr(uvicorn, "run", lambda app, **options: served.update(options))
    assert cli.main(["dashboard", "--db", str(path), "--port", "8765"]) == 0
    check = sqlite3.connect(path)
    assert check.execute("PRAGMA user_version").fetchone()[0] == db.SCHEMA_VERSION
    check.execute("SELECT risk_floor, risk_reasons FROM calls")  # what the pages now ask for
    assert served["host"] == "127.0.0.1"


@pytest.mark.parametrize(("told", "other"), [("ko", "en"), ("en", "ko")])
def test_the_made_up_session_reads_in_both_languages_without_a_model(tmp_path, told, other):
    db_path = tmp_path / "demo.db"
    conn = db.connect(db_path)
    demo.seed(conn, told)
    conn.close()
    client = TestClient(create_app(db_path, token=TOKEN, allowed_hosts=frozenset({HOST})), base_url=f"http://{HOST}")
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    assert events["untranslated"] == {"ko": 0, "en": 0}
    explained = [c for c in events["calls"] if c["intent"]]
    assert all(c["intent"]["alt"][other]["headline"] != c["intent"]["headline"] for c in explained)
    assert all("missing" not in c["intent"]["alt"][other] for c in explained)
    whys = [t for c in explained for t in c["targets"] if t["why"]]
    assert whys and all(other in t.get("why_alt", {}) for t in whys)


def test_an_explanation_is_sent_with_what_is_on_record_of_it_in_the_other_language(tmp_path):
    from anthouse import translate

    db_path = tmp_path / "ko.db"
    conn = db.connect(db_path)
    demo.seed(conn, "ko")
    # The made-up session comes with its other telling; a real one starts with none.
    with conn:
        conn.execute("DELETE FROM translations")
    conn.close()
    client = TestClient(create_app(db_path, token=TOKEN, allowed_hosts=frozenset({HOST})), base_url=f"http://{HOST}")
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    first = next(c for c in events["calls"] if c["intent"])
    assert first["intent"]["language"] == "ko"
    # Nothing translated yet: every Korean explanation is "missing" for an English reader, none for a Korean one.
    assert first["intent"]["alt"] == {"en": {"missing": True}}
    explained = sum(1 for c in events["calls"] if c["intent"])
    assert events["untranslated"] == {"ko": 0, "en": explained}

    conn = db.connect(db_path)
    with conn:
        translate.store(conn, "en", {first["intent"]["goal"]: "Find where refunds are computed"}, model="m", at="t")
    conn.close()
    events = client.get(f"/api/sessions/{demo.SESSION_ID}/events", headers=AUTH).json()
    again = next(c for c in events["calls"] if c["call_id"] == first["call_id"])
    assert again["intent"]["goal"] == first["intent"]["goal"]  # the original stays what it was
    assert again["intent"]["alt"]["en"]["goal"] == "Find where refunds are computed"
    assert again["intent"]["alt"]["en"]["missing"] is True  # its other sentences are still only in Korean
    assert again["intent"]["risk"] == first["intent"]["risk"]
