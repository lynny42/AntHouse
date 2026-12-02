"""Open the dashboard from somewhere else (the side panel's button).

Keeps one dashboard server running in the background, remembers how to reach
it, and opens a browser on the page for a given session or call.

The server is the same read-only, loopback-only one ``anthouse dashboard``
runs. Its access token is kept in an owner-only file so a later press can
reuse the running server instead of starting another.
"""

from __future__ import annotations

import json
import os
import platform
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlencode

from .store import db

LOOPBACK = "127.0.0.1"
TOKEN_ENV = "ANTHOUSE_DASHBOARD_TOKEN"


def state_path() -> Path:
    return db.default_db_path().parent / "dashboard.json"


def _port_answers(port: int) -> bool:
    try:
        with socket.create_connection((LOOPBACK, port), timeout=0.5):
            return True
    except OSError:
        return False


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((LOOPBACK, 0))
        return sock.getsockname()[1]


def running() -> dict | None:
    """The background server's ``{pid, port, token}`` if it is still up."""
    try:
        state = json.loads(state_path().read_text(encoding="utf-8"))
        if _alive(int(state["pid"])) and _port_answers(int(state["port"])):
            return state
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def ensure_server(wait_seconds: float = 8.0) -> dict:
    """Return the running server's state, starting one if there is none."""
    state = running()
    if state is not None:
        return state
    port, token = _free_port(), secrets.token_urlsafe(32)
    # The token goes to the child through its environment, not its arguments,
    # so it does not show in the process list.
    child = subprocess.Popen(  # noqa: S603 - fixed argument vector, no shell
        [sys.executable, "-m", "anthouse.cli", "dashboard", "--port", str(port)],
        env=os.environ | {TOKEN_ENV: token},
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.monotonic() + wait_seconds
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError("dashboard server exited while starting")
        if _port_answers(port):
            break
        time.sleep(0.1)
    else:
        child.terminate()
        raise RuntimeError("dashboard server did not start in time")
    state = {"pid": child.pid, "port": port, "token": token}
    path = state_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    with os.fdopen(handle, "w", encoding="utf-8") as out:
        json.dump(state, out)
    return state


def stop_server() -> bool:
    state = running()
    if state is None:
        return False
    try:
        os.kill(int(state["pid"]), 15)
    except OSError:
        return False
    state_path().unlink(missing_ok=True)
    return True


def build_url(
    state: dict, *, session_id: str | None = None, call_id: str | None = None, language: str | None = None
) -> str:
    """Address of the at-a-glance page, optionally on one session and call.

    Which session and call to show, and in which language, is not secret and
    rides in the query; the token stays in the fragment, which browsers never
    send to a server.
    """
    lang = language if language in ("ko", "en") else None
    query = {k: v for k, v in (("session", session_id), ("call", call_id), ("lang", lang)) if v}
    suffix = f"?{urlencode(query)}" if query else ""
    return f"http://localhost:{state['port']}/story.html{suffix}#token={state['token']}"


def _openers(url: str, *, is_wsl: bool) -> list[list[str]]:
    """Commands that hand ``url`` to the desktop's default browser, best first.

    Under WSL the address goes to Windows' own URL handler. ``explorer.exe`` is
    not used: given an address with a query string it opens a folder window
    instead of the browser.
    """
    openers: list[list[str]] = []
    if is_wsl:
        quoted = url.replace("'", "''")
        openers += [
            ["wslview", url],
            ["rundll32.exe", "url.dll,FileProtocolHandler", url],
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", f"Start-Process '{quoted}'"],
        ]
    return [*openers, ["xdg-open", url]]


def open_browser(url: str) -> bool:
    """Hand the address to the desktop's browser. Works from WSL too."""
    is_wsl = "microsoft" in platform.uname().release.lower()
    for argv in _openers(url, is_wsl=is_wsl):
        if shutil.which(argv[0]) is None:
            continue
        try:
            done = subprocess.run(  # noqa: S603 - fixed program, the address is one argument
                argv,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if done.returncode == 0:
            return True
    return False


def open_dashboard(payload: dict) -> dict:
    """The side panel's "open in dashboard" step. Never raises."""
    try:
        if not db.default_db_path().exists():
            return {"ok": False, "error": "no_store"}
        state = ensure_server()
        url = build_url(
            state,
            session_id=str(payload["session_id"]) if payload.get("session_id") else None,
            call_id=str(payload["call_id"]) if payload.get("call_id") else None,
            # The page opens in the language the panel is showing.
            language=str(payload["language"]) if payload.get("language") else None,
        )
        return {"ok": True, "url": url, "opened": open_browser(url)}
    except Exception as error:  # noqa: BLE001 - reported to the panel as data
        return {"ok": False, "error": type(error).__name__}
