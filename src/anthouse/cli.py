"""Command line entry point."""

from __future__ import annotations

import argparse
import os
import secrets
import socket
import sys
import tempfile
from collections.abc import Mapping
from pathlib import Path

from . import __version__
from .store import db

LOOPBACK = "127.0.0.1"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((LOOPBACK, 0))
        return sock.getsockname()[1]


def default_language(environ: Mapping[str, str] | None = None) -> str:
    """The language of the made-up session when none is asked for.

    Korean where the environment's locale is Korean, English anywhere else. The
    locale is read the way POSIX does: ``LC_ALL`` if set, else ``LC_MESSAGES``,
    else ``LANG``.
    """
    environ = os.environ if environ is None else environ
    for name in ("LC_ALL", "LC_MESSAGES", "LANG"):
        locale = environ.get(name)
        if locale:
            return "ko" if locale.lower().startswith("ko") else "en"
    return "en"


def _dashboard(args: argparse.Namespace) -> int:
    try:
        import uvicorn

        from .server.app import create_app
    except ImportError:
        print(
            "The dashboard needs extra packages. Install them with:\n"
            "  pip install 'anthouse[dashboard]'",
            file=sys.stderr,
        )
        return 1

    scratch = None
    page_language = ""
    if args.demo:
        from . import demo

        language = args.lang or default_language()
        scratch = tempfile.TemporaryDirectory(prefix="anthouse-demo-")
        db_path = Path(scratch.name) / "demo.db"
        conn = db.connect(db_path)
        demo.seed(conn, language)
        conn.close()
        # The pages open in the language the made-up session is told in.
        page_language = f"?lang={language}"
    else:
        db_path = args.db or db.default_db_path()
        if not db_path.exists():
            print(
                f"No audit store at {db_path}.\n"
                "Nothing has been recorded yet. To look around with made-up data, run:\n"
                "  anthouse dashboard --demo",
                file=sys.stderr,
            )
            return 1
        # The pages are served from a read-only connection, which cannot bring an older store up
        # to date. Do that first, so a store written by an earlier version opens.
        db.connect(db_path).close()

    port = args.port or _free_port()
    # A background launch hands the token over through the environment.
    token = os.environ.get("ANTHOUSE_DASHBOARD_TOKEN") or secrets.token_urlsafe(32)
    app = create_app(
        db_path,
        token=token,
        allowed_hosts=frozenset({f"{LOOPBACK}:{port}", f"localhost:{port}"}),
    )
    # The token rides in the URL fragment, which browsers never send to a
    # server or put in a Referer header.
    print(f"anthouse dashboard ({'demo data' if args.demo else db_path})")
    print(f"  at a glance : http://localhost:{port}/story.html{page_language}#token={token}")
    print(f"  analyst view: http://localhost:{port}/{page_language}#token={token}")
    print("Listening on 127.0.0.1 only. Press Ctrl+C to stop.", flush=True)
    try:
        # The bind address is fixed on purpose: this server is never exposed
        # beyond the local machine.
        uvicorn.run(app, host=LOOPBACK, port=port, log_level="warning", access_log=False)
    finally:
        if scratch is not None:
            scratch.cleanup()
    return 0


def _step(args: argparse.Namespace) -> int:
    """Run one pipeline step: JSON in on stdin, JSON out on stdout, exit 0 always.

    The caller is an agent hook, so a failure here is reported as data and
    must never turn into a blocked or failed tool call.
    """
    import json

    from . import pipeline

    try:
        payload = json.loads(sys.stdin.read() or "{}")
        if args.command == "open-dashboard":
            from . import launch

            result = launch.open_dashboard(payload)
        else:
            result = pipeline.run(args.command, payload, args.db)
    except Exception as error:  # noqa: BLE001
        result = {"ok": False, "error": type(error).__name__}
    json.dump(result, sys.stdout, ensure_ascii=False)
    return 0


def _stop(args: argparse.Namespace) -> int:
    from . import launch

    print("Stopped." if launch.stop_server() else "No background dashboard was running.")
    return 0


def _watch(args: argparse.Namespace) -> int:
    if not sys.platform.startswith("linux"):
        print("anthouse watch runs on Linux, including WSL on Windows.", file=sys.stderr)
        return 1
    from .oswatch import watch

    stats = watch.run(
        args.db or db.default_db_path(), seconds=args.seconds, windows=not args.no_windows, quiet=args.quiet
    )
    print(
        f"\nSeen: {stats['programs']} programs, {stats['connections']} connections. "
        f"Stored {stats['stored']} rows that the calls' own input did not show.\n"
        f"Commands tied to a call: {stats['tied by text']} by their text, {stats['tied by time']} by time alone; "
        f"{stats['not tied']} not tied.\n"
        f"Looked {stats['looks']} times; the longest gap between two looks was {stats['longest gap ms']} ms "
        f"({stats['gaps over 20 ms']} gaps over 20 ms)."
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="anthouse", description=__doc__)
    parser.add_argument("--version", action="version", version=f"anthouse {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)

    dashboard = commands.add_parser("dashboard", help="serve the local dashboard")
    dashboard.add_argument("--db", type=Path, help="audit store to read (default: the user store)")
    dashboard.add_argument("--port", type=int, default=0, help="port on 127.0.0.1 (default: any free)")
    dashboard.add_argument(
        "--demo", action="store_true", help="show a made-up session from a temporary store"
    )
    dashboard.add_argument(
        "--lang",
        choices=("ko", "en"),
        help="language of the made-up session, with --demo (default: ko in a Korean locale, else en)",
    )
    dashboard.set_defaults(run=_dashboard)

    for name, text in (
        ("prepare", "record a call about to be approved and build the explanation request"),
        ("store-intent", "validate and store a model's explanation"),
        ("observe", "record what a finished call did"),
        ("open-dashboard", "start the dashboard in the background if needed and open it in a browser"),
        ("rejudge", "derive all recorded observations again with the current rules"),
        ("translate-plan", "say how much of a session's explanations is only in the other language"),
        ("translate-prepare", "build the next requests for a session's untranslated sentences"),
        ("translate-store", "check and store a model's translations"),
    ):
        step = commands.add_parser(name, help=f"{text} (JSON on stdin)")
        step.add_argument("--db", type=Path, help="audit store to write (default: the user store)")
        step.set_defaults(run=_step)

    watch = commands.add_parser(
        "watch", help="follow what the agent's processes do at OS level and record it (runs until Ctrl+C)"
    )
    watch.add_argument("--db", type=Path, help="audit store to write (default: the user store)")
    watch.add_argument("--seconds", type=float, default=0, help="stop after this long (default: until Ctrl+C)")
    watch.add_argument("--no-windows", action="store_true", help="on WSL, do not start the Windows-side probe")
    watch.add_argument("--quiet", action="store_true", help="do not print each thing seen")
    watch.set_defaults(run=_watch)

    stop = commands.add_parser("stop-dashboard", help="stop the dashboard started in the background")
    stop.set_defaults(run=_stop)

    args = parser.parse_args(argv)
    return args.run(args)


if __name__ == "__main__":
    raise SystemExit(main())
