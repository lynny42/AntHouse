"""The made-up session, in both languages, and the language `--demo` picks."""

import re

import pytest

from anthouse import cli, demo
from anthouse.store import db

HANGUL = re.compile("[가-힣]")


def seeded(tmp_path, language):
    conn = db.connect(tmp_path / f"{language}.db")
    assert demo.seed(conn, language) == demo.SESSION_ID
    return conn


def texts(conn):
    """Every sentence of the session a person reads."""
    found = []
    for row in conn.execute("SELECT headline, task, goal, action_summary, future_use, risk_reason FROM intents"):
        found += [value for value in row if value]
    found += [row[0] for row in conn.execute("SELECT why FROM intent_targets")]
    return found


def test_both_languages_tell_the_same_session(tmp_path):
    korean, english = seeded(tmp_path, "ko"), seeded(tmp_path, "en")
    verdicts = "SELECT verdict, COUNT(*) FROM observations GROUP BY verdict ORDER BY verdict"
    counts = [tuple(row) for row in korean.execute(verdicts)]
    assert counts == [tuple(row) for row in english.execute(verdicts)]
    assert {verdict for verdict, _ in counts} == {"in_scope", "out_of_scope", "unexplained"}
    # Everything that is not a sentence is the same, row for row.
    for query in (
        "SELECT call_id, ts, tool, raw_input_masked, prompted, explain_status, outcome, duration_ms FROM calls ORDER BY call_id",
        "SELECT call_id, ts, op, target, target_kind, verdict, verdict_reason, success FROM observations ORDER BY id",
        "SELECT call_id, risk, explainer_confidence, risk_reason != '', future_use != '' FROM intents ORDER BY call_id",
        "SELECT call_id, path_or_glob, op FROM intent_targets ORDER BY id",
    ):
        assert [tuple(r) for r in korean.execute(query)] == [tuple(r) for r in english.execute(query)], query

    assert all(HANGUL.search(text) for text in texts(korean) if not text.isascii()) and any(
        HANGUL.search(text) for text in texts(korean)
    )
    assert not any(HANGUL.search(text) for text in texts(english))
    assert {row[0] for row in korean.execute("SELECT task FROM intents")} == {"부분 환불 버그 고치기"}
    assert {row[0] for row in english.execute("SELECT task FROM intents")} == {"Fix the partial refund bug"}
    for conn in (korean, english):
        # Every explained request has a headline, and all the sentences differ between the languages.
        assert conn.execute("SELECT COUNT(*) FROM intents WHERE headline = ''").fetchone()[0] == 0
        conn.close()


def test_the_sentences_keep_to_what_the_prompts_allow(tmp_path):
    limits = {"ko": (40, 50, 70, 40, 50), "en": (80, 100, 140, 80, 100)}
    for language, limit in limits.items():
        conn = seeded(tmp_path, language)
        for row in conn.execute("SELECT headline, goal, action_summary, future_use, risk_reason FROM intents"):
            assert all(len(value) <= most for value, most in zip(row, limit)), tuple(row)
        conn.close()


def test_the_session_is_english_unless_asked_otherwise(tmp_path):
    conn = db.connect(tmp_path / "default.db")
    demo.seed(conn)
    assert not any(HANGUL.search(text) for text in texts(conn))
    conn.close()
    assert len(demo._steps()) == len(demo._steps("ko")) == len(demo._steps("en"))
    with pytest.raises(ValueError):
        demo._steps("fr")


@pytest.mark.parametrize(
    ("environ", "expected"),
    [
        ({}, "en"),
        ({"LANG": "ko_KR.UTF-8"}, "ko"),
        ({"LANG": "ko"}, "ko"),
        ({"LANG": "en_US.UTF-8"}, "en"),
        ({"LANG": "C.UTF-8"}, "en"),
        ({"LANG": "ja_JP.UTF-8"}, "en"),
        ({"LC_ALL": "ko_KR.UTF-8", "LANG": "en_US.UTF-8"}, "ko"),
        ({"LC_ALL": "en_US.UTF-8", "LANG": "ko_KR.UTF-8"}, "en"),  # LC_ALL is the one in force
        ({"LC_ALL": "", "LANG": "ko_KR.UTF-8"}, "ko"),  # set but empty counts as not set
        ({"LC_MESSAGES": "ko_KR.UTF-8", "LANG": "en_US.UTF-8"}, "ko"),
    ],
)
def test_the_demo_language_follows_the_locale(environ, expected):
    assert cli.default_language(environ) == expected


def test_lang_is_an_option_of_the_dashboard_command(capsys):
    with pytest.raises(SystemExit):
        cli.main(["dashboard", "--demo", "--lang", "fr"])
    assert "invalid choice" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("argv", "environ", "expected"),
    [
        (["--lang", "ko"], {"LANG": "en_US.UTF-8"}, "ko"),  # asked for: the locale does not matter
        (["--lang", "en"], {"LANG": "ko_KR.UTF-8"}, "en"),
        ([], {"LANG": "ko_KR.UTF-8"}, "ko"),
        ([], {"LANG": "C.UTF-8"}, "en"),
    ],
)
def test_demo_seeds_and_opens_in_one_language(argv, environ, expected, monkeypatch, capsys):
    uvicorn = pytest.importorskip("uvicorn")
    for name in ("LC_ALL", "LC_MESSAGES", "LANG", "ANTHOUSE_DASHBOARD_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    for name, value in environ.items():
        monkeypatch.setenv(name, value)
    seeded_in = []
    seed = demo.seed
    monkeypatch.setattr(demo, "seed", lambda conn, language: seeded_in.append(language) or seed(conn, language))
    monkeypatch.setattr(uvicorn, "run", lambda *args, **kwargs: None)  # do not serve

    assert cli.main(["dashboard", "--demo", "--port", "8765", *argv]) == 0
    assert seeded_in == [expected]
    printed = capsys.readouterr().out
    assert f"http://localhost:8765/story.html?lang={expected}#token=" in printed
    assert f"http://localhost:8765/?lang={expected}#token=" in printed
