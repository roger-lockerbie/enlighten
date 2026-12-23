"""How the server process ends: with a real hasseb it skips Python's teardown (S12-G10)."""

from __future__ import annotations

import pytest

from server import __main__ as entry


class Left(Exception):
    pass


def test_a_real_run_leaves_without_teardown(monkeypatch, tmp_path):
    codes: list[int] = []

    def fake_exit(code: int) -> None:
        codes.append(code)
        raise Left

    monkeypatch.setattr(entry.os, "_exit", fake_exit)
    # No built app there, so the run ends at once with code 2, before any device is opened.
    with pytest.raises(Left):
        entry.main(["--dist", str(tmp_path / "missing")])
    assert codes == [2]


def test_a_real_run_leaves_the_same_way_after_an_error(monkeypatch):
    codes: list[int] = []

    def fake_exit(code: int) -> None:
        codes.append(code)
        raise Left

    async def broken(args):
        raise RuntimeError("the run failed")

    monkeypatch.setattr(entry.os, "_exit", fake_exit)
    monkeypatch.setattr(entry, "run", broken)
    with pytest.raises(Left):
        entry.main([])
    assert codes == [1]


def test_a_line_to_a_terminal_that_has_gone_is_passed_over(monkeypatch):
    def gone(*args, **kwargs):
        raise OSError("the terminal has gone")

    monkeypatch.setattr("builtins.print", gone)
    entry.say("still stopping")


def test_a_demo_run_returns_as_before(monkeypatch, tmp_path):
    def fake_exit(code: int) -> None:
        raise AssertionError("a demo run must not skip the teardown")

    monkeypatch.setattr(entry.os, "_exit", fake_exit)
    assert entry.main(["--demo", "--dist", str(tmp_path / "missing")]) == 2
