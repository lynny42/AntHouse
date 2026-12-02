import json
import os
import urllib.error
import urllib.request

import pytest

from anthouse import demo, launch
from anthouse.store import db


def test_address_keeps_the_token_out_of_the_query():
    url = launch.build_url({"port": 8123, "token": "tok"}, session_id="s 1", call_id="c&1")
    assert url == "http://localhost:8123/story.html?session=s+1&call=c%261#token=tok"
    assert launch.build_url({"port": 8123, "token": "tok"}) == "http://localhost:8123/story.html#token=tok"
    # The panel's language rides along; anything that is not a known language is dropped.
    assert launch.build_url({"port": 8123, "token": "tok"}, language="en") == (
        "http://localhost:8123/story.html?lang=en#token=tok"
    )
    assert "lang" not in launch.build_url({"port": 8123, "token": "tok"}, language="x&y=1")


def test_browser_is_given_the_address_as_one_argument(monkeypatch):
    seen = []
    monkeypatch.setattr(launch.shutil, "which", lambda name: name if name == "xdg-open" else None)
    monkeypatch.setattr(launch.platform, "uname", lambda: type("U", (), {"release": "6.6-generic"})())

    def fake_run(argv, **kwargs):
        seen.append(argv)
        return type("Done", (), {"returncode": 0})()

    monkeypatch.setattr(launch.subprocess, "run", fake_run)
    assert launch.open_browser("http://localhost:1/x?a=1&b=2#token=t") is True
    assert seen == [["xdg-open", "http://localhost:1/x?a=1&b=2#token=t"]]


def test_under_wsl_the_windows_url_handler_is_used_and_never_explorer(monkeypatch):
    url = "http://localhost:1/story.html?session=s&call=c#token=t"
    openers = launch._openers(url, is_wsl=True)
    assert [argv[0] for argv in openers] == ["wslview", "rundll32.exe", "powershell.exe", "xdg-open"]
    assert all(argv[0] != "explorer.exe" for argv in openers)
    assert openers[1] == ["rundll32.exe", "url.dll,FileProtocolHandler", url]
    quoted = launch._openers("http://x/?a='b'", is_wsl=True)[2][-1]
    assert quoted == "Start-Process 'http://x/?a=''b'''"

    seen = []
    monkeypatch.setattr(launch.shutil, "which", lambda name: name if name == "rundll32.exe" else None)
    monkeypatch.setattr(
        launch.platform, "uname", lambda: type("U", (), {"release": "6.6-microsoft-standard-WSL2"})()
    )
    monkeypatch.setattr(
        launch.subprocess,
        "run",
        lambda argv, **kwargs: seen.append(argv) or type("Done", (), {"returncode": 0})(),
    )
    assert launch.open_browser(url) is True
    assert seen == [["rundll32.exe", "url.dll,FileProtocolHandler", url]]


def test_no_store_is_reported_not_raised(tmp_path, monkeypatch):
    monkeypatch.setenv("ANTHOUSE_DB", str(tmp_path / "none.db"))
    assert launch.open_dashboard({"session_id": "s"}) == {"ok": False, "error": "no_store"}


def test_background_server_starts_once_and_is_reused(tmp_path, monkeypatch):
    path = tmp_path / "data" / "audit.db"
    monkeypatch.setenv("ANTHOUSE_DB", str(path))
    conn = db.connect(path)
    demo.seed(conn)
    conn.close()
    try:
        state = launch.ensure_server()
        assert launch.ensure_server() == state  # a second press reuses it
        assert oct(launch.state_path().stat().st_mode & 0o777) == "0o600"
        assert json.loads(launch.state_path().read_text())["token"] == state["token"]

        base = f"http://127.0.0.1:{state['port']}"
        with pytest.raises(urllib.error.HTTPError) as refused:
            urllib.request.urlopen(f"{base}/api/sessions", timeout=5)
        assert refused.value.code == 401
        request = urllib.request.Request(
            f"{base}/api/sessions", headers={"Authorization": f"Bearer {state['token']}"}
        )
        with urllib.request.urlopen(request, timeout=5) as answer:
            assert json.load(answer)["sessions"][0]["session_id"] == demo.SESSION_ID
    finally:
        assert launch.stop_server() is True
    assert launch.running() is None
    assert not os.path.exists(launch.state_path())
