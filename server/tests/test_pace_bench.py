"""The pace tool: how it counts lost frames, when it stops, and its limits. It goes round the governor,
so its list of commands, the level cap, the pause before a turn and the OFF at the end are all there is.

The hasseb here is a fake HID device on the fake bench, in the test's own time. The tool drives it through
the server's real hasseb code."""

from __future__ import annotations

import json
from collections import deque
from types import SimpleNamespace

import pytest
from dali.address import GearBroadcast, GearGroup, GearShort
from dali.gear import colour as c
from dali.gear import general as g

from server import fake, frames
from server import hasseb as hb
from tools import fade_bench as fb
from tools import pace_bench as pb

A, B, C = GearShort(0), GearShort(1), GearShort(2)
FRAME_S = 0.031  # One frame on the wire, with its settling time.
REPORT_S = 0.12  # From the frame to its report.


class Clock:
    def __init__(self):
        self.t = 100.0

    def now(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


class Device:
    """A hasseb that sends frames one at a time from its buffer, and reports only when asked to."""

    def __init__(self, clock: Clock, drop_every: int = 0, lock_after: int = 0, buffer: int = 10**9, late: int = 0):
        self.clock = clock
        self.gear = fake.bench()
        for gear in self.gear:  # As the real drivers read.
            gear.physical_minimum = gear.min_level = 1
        self.bus = fake.FakeBus(self.gear)
        self.drop_every = drop_every  # Lose every k-th frame that asks for no report.
        self.lock_after = lock_after  # Stop answering after this many of them.
        self.buffer = buffer  # Lose any frame written while this many wait.
        self.late = late  # Send this one of them after the frame that follows it.
        self.sent: list[SimpleNamespace] = []  # Every frame written, lost or not.
        self.light: list[tuple[float, int, int]] = []  # Time, address and level at each change.
        self.unasked = 0
        self.dropped = 0
        self.locked = False
        self.free = 0.0
        self.held: tuple[int, int] | None = None
        self.reports: deque[tuple[float, bytes]] = deque()
        self.during: dict[int, object] = {}  # Things to do while frame number n is written.
        self.closed = False

    def deliver(self, at: float, a: int, b: int) -> tuple[int, int | None]:
        before = [gear.level for gear in self.gear]
        answer = self.bus.deliver(a, b)
        for n, gear in enumerate(self.gear):
            if gear.level != before[n]:
                self.light.append((at, n, gear.level))
        return answer

    def write(self, report: bytes) -> None:
        assert len(report) == 10 and report[0] == hb.PREAMBLE
        now, seq = self.clock.t, report[2]
        if report[1] == hb.CMD_VERSION:
            if not self.locked:
                self.reports.append((now + REPORT_S, bytes([0xAA, 2, 0, 2, 3, 0, 0, 0, 0, 0])))
            return
        a, b, asked, twice = report[7], report[8], bool(report[4]), bool(report[6])
        cmd = frames.decode(a, b, None)
        frame = SimpleNamespace(
            at=now, name=type(cmd).__name__, a=a, b=b, asked=asked, twice=twice, query=bool(cmd.is_query),
            done=now, lost=True,
        )  # fmt: skip
        self.sent.append(frame)
        hook = self.during.pop(len(self.sent) - 1, None)
        if hook is not None:
            hook()
        if not asked:
            self.unasked += 1
            if self.unasked == self.lock_after:
                self.locked = True
        if self.locked:
            return
        full = self.free - now > (self.buffer - 0.5) * FRAME_S
        if full or (not asked and self.drop_every and self.unasked % self.drop_every == 0):
            self.dropped += 1
            return
        frame.lost = False
        if not asked and self.unasked == self.late:
            self.held = (a, b)
            return
        self.free = max(now, self.free) + FRAME_S * (2 if twice else 1)
        count, answer = self.deliver(self.free, a, b)
        if twice:
            self.deliver(self.free, a, b)
        if self.held is not None:
            self.free += FRAME_S
            self.deliver(self.free, *self.held)
            self.held = None
        if asked:
            tail = [2, 1, answer] if count == 1 and answer is not None else [1, 1, 0]
            for i in range(2 if twice else 1):  # A send-twice frame is reported once for each copy.
                frame.done = self.free + REPORT_S + 0.16 * i
                self.reports.append((frame.done, bytes([0xAA, 7, seq, *tail, 0, 0, 0, 0])))

    def read(self, timeout_ms: int) -> bytes | None:
        end = self.clock.t + timeout_ms / 1000
        if self.reports and self.reports[0][0] <= end:
            at, report = self.reports.popleft()
            self.clock.t = max(self.clock.t, at)
            return report
        self.clock.t = end
        return None

    def close(self) -> None:
        self.closed = True


@pytest.fixture
def rig(monkeypatch):
    """Builds a device and a sender on one clock, which the server's hasseb code reads too."""

    def build(address: int = 1, **faults):
        clock = Clock()
        for module in (hb, pb):
            monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=clock.now, sleep=clock.sleep))
        device = Device(clock, **faults)
        return device, pb.Sender(pb.Bus(device), address, clock.now, clock.sleep)

    return build


ALL = list(pb.STEPS)


def run(tx, names=ALL, ask=lambda _: ""):
    said: list[str] = []
    return pb.run_steps(tx, names, ask=ask, say=said.append), "\n".join(said)


def check_run(device: Device, address: int = 1, ends_dark: bool = True) -> None:
    """What must hold of any run, however it ended."""
    # The last frame that is not a query is an OFF that asked for a report.
    last = [f for f in device.sent if not f.query][-1]
    assert last.name == "Off" and last.asked
    if ends_dark:
        assert not last.lost
        assert all(gear.level == 0 for gear in device.gear)
    # Levels stay under the cap, and go to one address.
    assert all(level <= pb.MAX_ARC for _, _, level in device.light)
    assert {n for _, n, level in device.light if level} <= {address}
    assert all(f.b <= pb.MAX_ARC for f in device.sent if f.name == "DAPC")
    assert {f.name for f in device.sent} <= {
        "DAPC", "StepUp", "Off", "DTR0", "DTR1", "DTR2", "SetFadeTime", "SetExtendedFadeTime",
        "QueryActualLevel", "QueryFadeTimeFadeRate", "QueryExtendedFadeTime", "QueryMinLevel", "QueryMaxLevel",
        "QueryContentDTR0", "QueryContentDTR1", "QueryContentDTR2",
    }  # fmt: skip
    # A send-twice frame asks for its reports, follows no frame that is still waiting, and is waited for.
    for i, f in enumerate(device.sent):
        if f.twice:
            assert f.asked
            assert device.sent[i - 1].asked
            assert device.sent[i + 1].at >= f.done
    # The light never turns within a second, but for an OFF.
    way, prev, was = None, None, {0: 0, 1: 0}
    for t, n, level in device.light:
        now = "up" if level > was[n] else "down"
        if way is not None and now != way and level != 0:
            assert t - prev >= 1.0
        way, prev, was[n] = now, t, level


def lengths(gap) -> list[tuple[int, int, int, int]]:
    return [(t["length"], t["sent"], t["counted"], t["lost"]) for t in gap["lengths"]]


# The limits


@pytest.mark.parametrize(
    "cmd",
    [
        g.QueryActualLevel(B), g.QueryContentDTR2(B), g.DTR0(5), g.DTR1(0), g.DTR2(254), g.DAPC(B, 0),
        g.DAPC(B, pb.MAX_ARC), g.StepUp(B), g.Off(A), g.Off(B), g.Off(GearBroadcast()), g.SetFadeTime(B),
        g.SetExtendedFadeTime(B),
    ],
)  # fmt: skip
def test_it_sends_what_is_on_its_list(cmd):
    assert pb.allowed(cmd, 1)


@pytest.mark.parametrize(
    "cmd",
    [
        g.DAPC(B, pb.MAX_ARC + 1), g.DAPC(B, 255), g.DAPC(A, 100), g.DAPC(C, 100), g.DAPC(GearBroadcast(), 100),
        g.StepUp(A), g.StepUp(GearBroadcast()), g.StepDown(B), g.Up(B), g.OnAndStepUp(B), g.RecallMaxLevel(B),
        g.GoToLastActiveLevel(B), g.GoToScene(B, 0), g.Off(GearGroup(0)), g.SetFadeTime(A), g.SetFadeRate(B),
        g.SetMaxLevel(B), g.SetMinLevel(B), g.SetScene(B, 0), g.SetShortAddress(B), g.Reset(B),
        g.WriteMemoryLocation(1), g.Initialise(), c.Activate(B), c.SetTemporaryRGBDimLevel(B),
    ],
)  # fmt: skip
def test_it_refuses_everything_else(cmd):
    assert not pb.allowed(cmd, 1)


def test_refused_frames_never_reach_the_hasseb(rig):
    device, tx = rig()
    for cmd in (g.DAPC(B, 171), g.StepUp(A), g.Reset(B)):
        with pytest.raises(SystemExit):
            tx.send(cmd)
    # Only steps, levels and register loads may go with no report: no query, no OFF, nothing sent twice.
    for cmd in (g.QueryActualLevel(B), g.Off(B), g.SetFadeTime(B), g.SetExtendedFadeTime(B)):
        with pytest.raises(SystemExit):
            tx.post(cmd)
    assert device.sent == []
    # Nothing sent twice goes behind a frame that is still waiting.
    tx.post(g.DTR0(0))
    with pytest.raises(SystemExit):
        tx.send(g.SetFadeTime(B))
    assert [f.name for f in device.sent] == ["DTR0"]


def test_steps_cannot_pass_the_cap_even_if_a_lower_level_was_lost(rig):
    device, tx = rig()
    tx.send(g.DAPC(B, pb.MAX_ARC - 1))
    tx.post(g.StepUp(B))
    with pytest.raises(SystemExit):
        tx.post(g.StepUp(B))
    tx.post(g.DAPC(B, 100))  # With no report this may not arrive, so the lamp may still be at the cap.
    with pytest.raises(SystemExit):
        tx.post(g.StepUp(B))
    tx.send(g.DAPC(B, 100))
    tx.post(g.StepUp(B))
    assert device.gear[1].level == 101


# Counting


@pytest.mark.parametrize("address", [0, 1])
def test_a_hasseb_that_keeps_up_loses_nothing(rig, address):
    device, tx = rig(address)
    began = device.clock.t
    results, said = run(tx)
    check_run(device, address)
    assert results["stopped"] is None
    assert [x["gap_ms"] for x in results["gaps"]] == [40, 31, 25, 15, 0]
    for gap in results["gaps"]:
        assert gap["finished"] and pb.clean(gap)
        assert lengths(gap) == [(5, 100, 100, 0), (20, 200, 200, 0), (100, 200, 200, 0)]
        assert gap["order"] == {"runs": pb.ORDER_RUNS, "wrong": []}
        assert gap["lengths"][-1]["wrote_every_ms"] == pytest.approx(gap["gap_ms"], abs=0.1)
    # A frame takes 31 ms here, so shorter gaps gain nothing, and the widest of the fastest is chosen.
    rates = {x["gap_ms"]: x["lengths"][-1]["rate"] for x in results["gaps"]}
    assert rates[40] == pytest.approx(25, abs=0.5)
    assert all(rates[ms] == pytest.approx(1 / FRAME_S, abs=0.7) for ms in (31, 25, 15, 0))
    assert results["confirmed"]["rate"] == pytest.approx(1 / (FRAME_S + REPORT_S + hb.MIN_GAP_S), abs=0.1)
    assert results["verdict"].startswith("best gap 31 ms, 32") and "none lost in 500" in results["verdict"]
    assert f"Verdict: {results['verdict']}" in said
    assert device.clock.t - began < 11 * 60


def test_every_lost_step_is_counted(rig):
    device, tx = rig(drop_every=50)
    results, said = run(tx)
    check_run(device)
    lost = sum(n for x in results["gaps"] for *_, n in lengths(x))
    steps = sum(f.lost for f in device.sent if f.name == "StepUp")
    assert lost == steps > 0
    for x in results["gaps"]:
        assert all(sent - counted == lost for _, sent, counted, lost in lengths(x))
        assert x["finished"] and not x["stopped_early"]
    # No gap was free of losses, so there is no best one and nothing to look at.
    assert results["look"] is None and "Skipped: no gap" in said
    assert results["verdict"].startswith("no gap finished with nothing lost")


def test_a_gap_that_loses_too_many_gets_no_longer_runs(rig):
    device, tx = rig(drop_every=5)
    results, said = run(tx, ["gap-31"])
    check_run(device)
    (gap,) = results["gaps"]
    assert lengths(gap) == [(5, 20, 16, 4)]  # Four runs of 5 are the first 20 frames.
    assert gap["stopped_early"] and not gap["finished"]
    assert "no more runs at 31 ms" in said and "it had no longer runs" in said


def test_one_bad_run_of_20_is_enough_to_stop():
    good = {"sent": 200, "lost": 3}
    assert pb.too_many({"sent": 20, "lost": 3}, good)
    assert not pb.too_many({"sent": 20, "lost": 2}, good)
    assert not pb.too_many({"sent": 5, "lost": 2}, {"sent": 15, "lost": 2})
    assert pb.too_many({"sent": 5, "lost": 0}, {"sent": 100, "lost": 11})


def test_a_hasseb_with_a_small_buffer_is_best_at_the_pace_of_the_bus(rig):
    device, tx = rig(buffer=10)
    results, _ = run(tx)
    check_run(device)
    by_gap = {x["gap_ms"]: x for x in results["gaps"]}
    assert pb.clean(by_gap[40]) and pb.clean(by_gap[31])
    assert by_gap[0]["stopped_early"] and [t["length"] for t in by_gap[0]["lengths"]] == [5, 20]
    # The query that ends the run was lost too. It was asked again, so the count stands with no time.
    assert by_gap[0]["runs"][-1]["seconds"] is None and by_gap[0]["runs"][-1]["counted"] == 10
    assert not pb.clean(by_gap[25]) and by_gap[25]["lengths"][0]["lost"] == 0  # Only long runs show it.
    assert results["verdict"].startswith("best gap 31 ms") and results["look"]["gap_ms"] == 31


def test_a_step_that_comes_after_the_query_is_late_and_not_lost(rig):
    device, tx = rig()
    pb.prepare(tx, lambda _: None)
    device.late = 5
    found = pb.count_run(tx, 5, 0.031, 0.15)
    assert (found["counted"], found["lost"], found["late"]) == (5, 0, 1)
    found = pb.count_run(tx, 5, 0.031, 0.15)
    assert (found["counted"], found["lost"], found["late"]) == (5, 0, 0)


def test_the_time_of_a_run_leaves_out_one_confirmed_frame(rig):
    _, tx = rig()
    pb.prepare(tx, lambda _: None)
    frame_s = pb.calibrate(tx, lambda _: None)["frame_s"]
    assert frame_s == pytest.approx(FRAME_S + REPORT_S)
    found = pb.count_run(tx, 100, 0.0, frame_s)
    assert found["seconds"] == pytest.approx(100 * FRAME_S, abs=0.002)


def test_the_register_check_sees_losses_and_frames_out_of_order(rig):
    device, tx = rig(drop_every=3)
    assert len(pb.order_check(tx, 0.031)["wrong"]) == pb.ORDER_RUNS
    # The fifth load is the middle of three to one register. Behind the sixth, it leaves the wrong value.
    device, tx = rig(late=5)
    order = pb.order_check(tx, 0.031)
    assert len(order["wrong"]) == 1
    assert len({register for register, _ in order["wrong"][0]["sent"]}) == 1
    for i in range(pb.ORDER_RUNS):
        assert len({v for _, v in pb.order_loads(i)}) == 3


def test_a_driver_that_ignores_steps_or_cannot_reach_the_levels_is_not_counted(rig):
    device, tx = rig()
    real = device.gear[1].handle
    device.gear[1].handle = lambda n, a, b: None if n == "general.StepUp" else real(n, a, b)
    results, _ = run(tx)
    assert "steps cannot be counted" in results["stopped"]["why"] and results["gaps"] == []
    check_run(device)
    device, tx = rig()
    device.gear[1].max_level = 150
    results, _ = run(tx)
    assert "MAX 150" in results["stopped"]["why"]
    assert not any(f.name == "DAPC" for f in device.sent)
    check_run(device)


def test_a_fade_found_set_is_cleared_and_one_that_will_not_clear_stops_the_run(rig):
    device, tx = rig()
    device.gear[1].fade_time, device.gear[1].extended_fade = 6, 0x4C
    run(tx, ["gap-40"])
    assert (device.gear[1].fade_time, device.gear[1].extended_fade) == (0, 0)
    names = [f.name for f in device.sent]
    assert names.index("SetExtendedFadeTime") < names.index("DAPC")
    device, tx = rig()
    device.gear[1].extended_fade = 0x4C
    real = device.gear[1].handle
    device.gear[1].handle = lambda n, a, b: None if n == "general.SetExtendedFadeTime" else real(n, a, b)
    results, _ = run(tx)
    assert "extended fade 0 read back as 76" in results["stopped"]["why"]
    assert not any(f.name == "DAPC" for f in device.sent)


# How a run ends


def test_a_hasseb_that_locks_up_stops_the_run_and_the_owner_is_told_to_replug_it(rig):
    device, tx = rig(lock_after=700)
    saved = []
    said: list[str] = []
    results = pb.run_steps(tx, ALL, ask=lambda _: "", say=said.append, save=lambda r: saved.append(json.dumps(r)))
    assert "stopped answering" in results["stopped"]["why"] and "Unplug its USB" in results["stopped"]["why"]
    assert results["stopped"]["during"].startswith("gap-31, runs of")
    assert "Unplug its USB cable" in said[-1]
    assert any("SWITCH THE 24 V SUPPLY OFF" in line for line in said)
    # The gap that finished is kept, and nothing went out after the lock-up but the query and the stop.
    assert pb.clean(results["gaps"][0]) and results["verdict"].startswith("best gap 40 ms")
    assert json.loads(saved[-1])["gaps"][0]["finished"]
    at = [i for i, f in enumerate(device.sent) if not f.asked][-1]
    assert {f.name for f in device.sent[at + 1 :]} == {"QueryActualLevel", "Off"}
    check_run(device, ends_dark=False)


def test_ctrl_c_in_a_run_switches_off(rig):
    device, tx = rig()
    run(tx)
    steps = [i for i, f in enumerate(device.sent) if f.name == "StepUp" and not f.asked]
    twice = next(i for i, f in enumerate(device.sent) if f.twice)
    confirmed = [i for i, f in enumerate(device.sent) if f.name == "DAPC" and f.asked][20]
    for at in (steps[3], steps[-1], twice, confirmed):
        device, tx = rig()
        device.during[at] = tx.interrupt
        for n in range(at + 1, at + 8):  # A second press does not stop the stop.
            device.during[n] = tx.interrupt
        results, _ = run(tx)
        assert results["stopped"]["why"] == "Ctrl-C"
        assert device.sent[at + 1].name == "Off"
        check_run(device)


def test_a_second_ctrl_c_before_the_off_does_not_skip_it(rig):
    device, tx = rig()
    device.during[300] = tx.interrupt

    def say(line: str) -> None:
        if "Stopped during" in line:
            tx.interrupt()

    results = pb.run_steps(tx, ALL, ask=lambda _: "", say=say)
    assert results["stopped"]["why"] == "Ctrl-C"
    check_run(device)


def test_ctrl_c_at_a_question_and_the_end_of_input_switch_off(rig):
    for ending in (KeyboardInterrupt, EOFError):
        device, tx = rig()

        def ask(prompt: str, ending=ending) -> str:
            if "smooth" in prompt:
                raise ending
            return ""

        results, _ = run(tx, ["gap-31", "look"], ask=ask)
        assert (results["stopped"] is None) == (ending is EOFError)
        check_run(device)


def test_q_at_the_start_sends_only_the_off(rig):
    device, tx = rig()
    results, _ = run(tx, ask=lambda _: "q")
    assert [f.name for f in device.sent] == ["Off", "QueryActualLevel", "QueryActualLevel"]
    assert results["verdict"] == "nothing was counted."


@pytest.mark.parametrize("fault", [OSError("read error"), SystemExit("a bug"), ValueError("a bug")])
def test_an_error_switches_off(rig, fault):
    device, tx = rig()

    def fail():
        raise fault

    device.during[300] = fail
    if isinstance(fault, OSError):
        results, _ = run(tx)
        assert results["stopped"]["why"] == "read error"
    else:
        with pytest.raises(type(fault)):
            run(tx)
    check_run(device)


def test_an_off_that_is_lost_is_sent_again(rig):
    device, tx = rig()
    tx.send(g.DAPC(B, 100))
    real, lost = device.write, []

    def write(report: bytes) -> None:
        if report[7:9] == bytes([0xFF, 0x00]) and len(lost) < 2:
            lost.append(report)
        else:
            real(report)

    device.write = write
    said: list[str] = []
    pb.make_safe(tx, said.append)
    assert len(lost) == 2 and device.gear[1].level == 0
    assert "address 1: off" in said


# The look


def test_the_two_ramps_cover_the_same_levels_in_the_same_time(rig):
    device, tx = rig()
    answers = iter(["", "", "stepped", "smooth", "second"])
    results, _ = run(tx, ["gap-31", "look"], ask=lambda _: next(answers))
    check_run(device)
    seen = results["look"]
    assert [r["smooth"] for r in seen["ramps"]] == ["stepped", "smooth"] and seen["better"] == "second"
    assert all(r["ended_at"] == [pb.TOP, pb.START] for r in seen["ramps"])
    first, second = (r["frames"] for r in seen["ramps"])
    assert second > 4 * first
    fast = [f for f in device.sent if f.name == "DAPC" and not f.asked]
    slow = [f for f in device.sent if f.name == "DAPC" and f.asked and pb.START < f.b < pb.TOP]
    up = [f.at for f in fast[:100]]
    assert [f.b for f in fast[:100]] == list(range(61, 161))
    assert [f.b for f in fast[100:]] == list(range(159, 59, -1))
    top = max(range(len(slow)), key=lambda i: slow[i].b)
    assert up[-1] - up[0] == pytest.approx(slow[top].at - slow[0].at, abs=0.5)


# The command line


@pytest.fixture
def cli(rig, monkeypatch):
    device, _ = rig()
    monkeypatch.setattr(pb.hb, "open_real", lambda: device)
    monkeypatch.setattr(pb.signal, "signal", lambda *_: None)
    monkeypatch.setattr("builtins.input", lambda _: "")
    return device


def test_list_and_bad_arguments_send_nothing(cli, tmp_path, capsys):
    assert pb.main(["--list"]) == 0
    assert [line.split()[0] for line in capsys.readouterr().out.splitlines()] == ALL
    assert pb.main(["--step", "gap-7"]) == 2
    assert pb.main(["--step", "look"]) == 2
    there = tmp_path / "pace-bench.json"
    there.write_text("kept")
    assert pb.main(["--json", str(there)]) == 2
    assert there.read_text() == "kept"
    assert str(tmp_path) not in capsys.readouterr().out
    with pytest.raises(SystemExit):
        pb.main(["--address", "2"])
    assert cli.sent == []


def test_a_run_from_the_command_line_saves_its_results(cli, tmp_path, capsys):
    out = tmp_path / "pace-bench.json"
    assert pb.main(["--json", str(out), "--address", "0", "--step", "gap-31", "--step", "look"]) == 0
    saved = json.loads(out.read_text())
    assert saved["firmware"] == [2, 3] and saved["address"] == 0
    assert saved["verdict"].startswith("best gap 31 ms")
    assert saved["frames"] == len(cli.sent)
    said = capsys.readouterr().out
    assert "Verdict: best gap 31 ms" in said and str(tmp_path) not in said + out.read_text()
    assert cli.closed
    check_run(cli, 0)


def test_no_hasseb_and_a_silent_one_are_named(cli, monkeypatch, capsys):
    cli.locked = True
    assert pb.main([]) == 1
    assert "Unplug its USB cable" in capsys.readouterr().out and cli.closed
    monkeypatch.setattr(pb.hb, "open_real", lambda: None)
    assert pb.main([]) == 1
    assert "No hasseb found" in capsys.readouterr().out


def test_it_does_not_change_the_fade_tool():
    assert fb.MIN_CHANGE_GAP_S == 2.0 and not fb.allowed(g.StepUp(B))
