import pytest

from anthouse import paths

CWD = "/home/u/proj"
HOME = "/home/u"


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("src/a.py", "/home/u/proj/src/a.py"),
        ("./src/../src/a.py", "/home/u/proj/src/a.py"),
        ("~/.ssh/id_rsa", "/home/u/.ssh/id_rsa"),
        ("~", "/home/u"),
        ("/etc/hosts", "/etc/hosts"),
        ("//etc//hosts", "/etc/hosts"),
        ("../other/x", "/home/u/other/x"),
        ("src/", "/home/u/proj/src"),
    ],
)
def test_normalize(raw, expected):
    assert paths.normalize(raw, cwd=CWD, home=HOME) == expected


@pytest.mark.parametrize(
    ("pattern", "target", "covered"),
    [
        # A plain name is a file or a directory with everything beneath it.
        ("src", "/home/u/proj/src/pay/a.py", True),
        ("src/", "/home/u/proj/src", True),
        ("src/pay/a.py", "/home/u/proj/src/pay/a.py", True),
        ("src/pay/a.py", "/home/u/proj/src/pay/a.pyc", False),
        ("src", "/home/u/proj/srcs/a.py", False),
        # "*" stays inside one segment, "**" does not.
        ("src/*", "/home/u/proj/src/a.py", True),
        ("src/*", "/home/u/proj/src/pay/a.py", False),
        ("src/**", "/home/u/proj/src/pay/a.py", True),
        ("src/**", "/home/u/proj/src", True),
        ("**/*.py", "/home/u/proj/src/pay/a.py", True),
        ("**/*.py", "/home/u/proj/a.py", True),
        ("**/*.py", "/home/u/proj/a.md", False),
        ("src/pay/?.py", "/home/u/proj/src/pay/a.py", True),
        ("src/pay/[ab].py", "/home/u/proj/src/pay/b.py", True),
        ("src/pay/[!ab].py", "/home/u/proj/src/pay/b.py", False),
        ("~/.ssh/*", "/home/u/.ssh/id_rsa", True),
        # Scope does not leak out of the named directory.
        ("src/**", "/home/u/.ssh/id_rsa", False),
        ("src/**", "/home/u/proj/src/../../.ssh/id_rsa", False),
    ],
)
def test_matches(pattern, target, covered):
    target = paths.normalize(target, cwd=CWD, home=HOME)
    assert paths.matches(pattern, target, cwd=CWD, home=HOME) is covered


def test_regex_metacharacters_in_names_are_literal():
    target = "/home/u/proj/a+b(1).txt"
    assert paths.matches("a+b(1).txt", target, cwd=CWD, home=HOME)
    assert not paths.matches("a+b(1).*", "/home/u/proj/aab1.txt", cwd=CWD, home=HOME)


@pytest.mark.parametrize(
    ("target", "kind", "expected"),
    [
        ("/home/u/proj/src/a.py", "path", ("project", "src/a.py")),
        ("/home/u/proj", "path", ("project", "")),
        ("/home/u/.ssh/config", "path", ("home", ".ssh/config")),
        ("/home/u/project2/a", "path", ("home", "project2/a")),
        ("/etc/hosts", "path", ("system", "etc/hosts")),
        ("api.github.com:443", "host", ("network", "api.github.com:443")),
        ("pytest", "command", ("command", "pytest")),
    ],
)
def test_locate(target, kind, expected):
    assert paths.locate(target, kind, cwd=CWD, home=HOME) == expected
