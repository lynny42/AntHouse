"""The local dashboard server.

It is deliberately small and closed:

* it only ever answers GET and HEAD, and opens the store read-only;
* it is meant to be bound to 127.0.0.1 (see ``anthouse.cli``) and rejects any
  request whose Host header is not that loopback address, which stops DNS
  rebinding from another site;
* the API needs a per-launch bearer token;
* a strict Content-Security-Policy forbids inline script and style and any
  third-party origin, because paths and commands in the store are
  attacker-influenced text.
"""

from __future__ import annotations

import secrets
from importlib import resources
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from ..store import db
from . import queries

def static_dir() -> Path:
    return Path(str(resources.files("anthouse.dashboard").joinpath("static")))


CONTENT_SECURITY_POLICY = "; ".join(
    [
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ]
)


def create_app(db_path: Path, *, token: str, allowed_hosts: frozenset[str]) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    root = static_dir()

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if request.headers.get("host", "") not in allowed_hosts:
            response: Response = JSONResponse({"detail": "unknown host"}, status_code=403)
        elif request.method not in ("GET", "HEAD"):
            response = JSONResponse({"detail": "read-only"}, status_code=405)
        else:
            response = await call_next(request)
        response.headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        response.headers["Cache-Control"] = "no-store"
        return response

    def authorised(request: Request) -> None:
        supplied = request.headers.get("authorization", "")
        if not secrets.compare_digest(supplied.encode(), f"Bearer {token}".encode()):
            raise HTTPException(status_code=401, detail="missing or wrong token")

    def store():
        conn = db.connect_readonly(db_path)
        try:
            yield conn
        finally:
            conn.close()

    @app.get("/api/sessions", dependencies=[Depends(authorised)])
    def sessions(conn=Depends(store)):
        return {"sessions": queries.list_sessions(conn)}

    @app.get("/api/sessions/{session_id}/events", dependencies=[Depends(authorised)])
    def events(session_id: str, conn=Depends(store)):
        payload = queries.session_events(conn, session_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="no such session")
        return payload

    @app.get("/api/calls/{call_id}", dependencies=[Depends(authorised)])
    def call(call_id: str, conn=Depends(store)):
        payload = queries.call_detail(conn, call_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="no such call")
        return payload

    app.mount("/", StaticFiles(directory=root, html=True), name="static")
    return app
