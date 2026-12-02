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
