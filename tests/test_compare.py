import pytest

from anthouse.compare import Baseline, Expected, Observed, judge

CWD = "/home/u/proj"
HOME = "/home/u"


def verdict(obs, expected, **kwargs):
    result = judge(obs, expected, cwd=CWD, home=HOME, **kwargs)
    return result.verdict, result.reason


def test_expected_write_is_in_scope():
    obs = Observed("write", "/home/u/proj/src/a.py", "path")
    assert verdict(obs, [Expected("src/**", "write")]) == ("in_scope", "matched")


def test_saying_write_also_covers_reading_the_same_file():
    obs = Observed("read", "/home/u/proj/.env", "path")
    assert verdict(obs, [Expected(".env", "write")]) == ("in_scope", "matched")


def test_saying_read_does_not_cover_writing():
    obs = Observed("write", "/home/u/proj/pyproject.toml", "path")
    assert verdict(obs, [Expected("pyproject.toml", "read")]) == ("out_of_scope", "op_mismatch")


def test_saying_write_does_not_cover_deleting():
    obs = Observed("delete", "/home/u/proj/src/a.py", "path")
    assert verdict(obs, [Expected("src/**", "write")]) == ("out_of_scope", "op_mismatch")


def test_path_outside_the_stated_scope():
    obs = Observed("read", "/home/u/.ssh/id_rsa", "path")
    assert verdict(obs, [Expected("src/**", "read")]) == ("out_of_scope", "target_not_expected")


def test_no_explanation_outside_the_project_is_unexplained():
    obs = Observed("read", "/home/u/.ssh/config", "path")
    assert verdict(obs, None) == ("unexplained", "no_intent")


def test_no_explanation_for_a_write_is_unexplained_even_in_the_project():
    obs = Observed("write", "/home/u/proj/src/a.py", "path")
    assert verdict(obs, None) == ("unexplained", "no_intent")


def test_project_reads_are_baseline_with_or_without_an_explanation():
    obs = Observed("read", "/home/u/proj/tests/test_a.py", "path")
    assert verdict(obs, None) == ("in_scope", "baseline")
    assert verdict(obs, [Expected("src/**", "read")]) == ("in_scope", "baseline")


@pytest.mark.parametrize(
    "name", [".env", ".env.production", "deploy/server.pem", "config/secrets.yaml", ".npmrc"]
)
def test_sensitive_files_are_never_baseline(name):
    obs = Observed("read", f"/home/u/proj/{name}", "path")
    assert verdict(obs, None) == ("unexplained", "no_intent")
    assert verdict(obs, [Expected("src/**", "read")]) == ("out_of_scope", "target_not_expected")


def test_baseline_can_be_turned_off():
    obs = Observed("read", "/home/u/proj/tests/test_a.py", "path")
    assert verdict(obs, None, baseline=Baseline(enabled=False)) == ("unexplained", "no_intent")


def test_an_empty_explanation_is_not_the_same_as_no_explanation():
    obs = Observed("write", "/home/u/proj/src/a.py", "path")
    assert verdict(obs, []) == ("out_of_scope", "target_not_expected")


@pytest.mark.parametrize(
    ("pattern", "target", "expected"),
    [
        ("pypi.org", "pypi.org:443", "in_scope"),
        ("https://pypi.org/simple/", "pypi.org:443", "in_scope"),
        ("*.github.com", "api.github.com:443", "in_scope"),
        ("pypi.org:443", "pypi.org:8080", "out_of_scope"),
        ("pypi.org", "paste.example.net:443", "out_of_scope"),
        ("pypi.org", "pypi.org.evil.example:443", "out_of_scope"),
    ],
)
def test_network_targets(pattern, target, expected):
    obs = Observed("network", target, "host")
    assert verdict(obs, [Expected(pattern, "network")])[0] == expected


def test_a_path_scope_never_covers_a_network_action():
    obs = Observed("network", "paste.example.net:443", "host")
    assert verdict(obs, [Expected("**", "read")]) == ("out_of_scope", "target_not_expected")


@pytest.mark.parametrize(
    ("pattern", "target", "expected"),
    [
        ("pytest", "pytest", "in_scope"),
        ("pytest tests/ -q", "pytest", "in_scope"),
        ("/usr/bin/git", "git", "in_scope"),
        # The programs a command line runs are part of the explained call itself.
        ("git", "curl", "in_scope"),
    ],
)
def test_commands(pattern, target, expected):
    obs = Observed("exec", target, "command")
    assert verdict(obs, [Expected(pattern, "exec")])[0] == expected
