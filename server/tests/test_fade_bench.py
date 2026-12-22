"""The fade tool's limits: its list of commands, the level cap, the pause between changes of light,
and that the tapes end off with no fade whatever happens. It goes round the governor, so these limits
are all there is."""

from __future__ import annotations

import pytest
from dali.address import GearBroadcast, GearGroup, GearShort
from dali.gear import colour as c
from dali.gear import general as g

from server import fake, frames
from server import protocol as p
from tools import fade_bench as fb

A, B, C = GearShort(0), GearShort(1), GearShort(2)
LIGHT = ("general.DAPC", "general.Off", "colour.Activate")


class Clock:
    def __init__(self):
        self.t = 100.0

    def now(self) -> float:
        return self.t

    def sleep(self, s: float) -> None:
        self.t += s


class Bus:
    """The fake bench behind a transmit that takes 160 ms of the test's clock, as the hasseb does."""

    def __init__(self, clock: Clock, fail_on: str | None = None, fail_times: int = 10**9):
        self.clock = clock
        self.gear = fake.bench()
        self.bus = fake.FakeBus(self.gear)
        self.sent: list[tuple[float, str, int, int]] = []  # The time is when the frame was written.
        self.fail_on = fail_on
        self.fail_times = fail_times
        self.lost = False  # A frame that times out never reached the drivers.
        self.during: dict[int, object] = {}  # Things to do while frame number n is with the hasseb.

    def transmit(self, a, b, expect, twice):
        started = self.clock.t
        cmd = frames.decode(a, b, self.bus.previous)
        name = frames.name(cmd) if cmd is not None else "unknown"
        hook = self.during.pop(len(self.sent), None)
        if self.fail_on is not None and name in self.fail_on.split() and self.fail_times > 0:
            self.fail_times -= 1
            self.sent.append((started, name, a, b))
            self.clock.t += 0.4
            if not self.lost:
                self.bus.deliver(a, b)
            return (p.HASSEB_TIMEOUT, 0)
        self.sent.append((started, name, a, b))
        if hook is not None:
            hook()
        self.clock.t += 0.32 if twice else 0.16
        count, answer = self.bus.deliver(a, b)
        if twice:
            self.bus.deliver(a, b)
        if count == 1 and answer is not None:
            return (p.REPLY, answer)
        return (p.NO_REPLY, 0)


def rig(fail_on: str | None = None, fail_times: int = 10**9):
    clock = Clock()
    bus = Bus(clock, fail_on, fail_times)
    return clock, bus, fb.Sender(bus, clock.now, clock.sleep)


@pytest.mark.parametrize(
    "cmd",
    [
        g.QueryActualLevel(A),
        g.QueryStatus(B),
        g.DTR0(5),
        g.DTR1(0),
        g.DTR2(254),
        g.EnableDeviceType(8),
        c.QueryColourValue(A),
        g.DAPC(A, 0),
        g.DAPC(B, fb.MAX_ARC),
        g.Off(A),
        g.Off(GearBroadcast()),
        g.SetFadeTime(A),
        g.SetFadeRate(B),
        g.SetExtendedFadeTime(A),
        c.SetTemporaryColourTemperature(A),
        c.SetTemporaryRGBDimLevel(B),
        c.Activate(B),
    ],
)
def test_it_sends_what_is_on_its_list(cmd):
    assert fb.allowed(cmd)


@pytest.mark.parametrize(
    "cmd",
    [
        g.DAPC(A, fb.MAX_ARC + 1),
        g.DAPC(A, 254),
        g.DAPC(A, 255),
        g.DAPC(C, 100),
        g.DAPC(GearBroadcast(), 100),
        g.DAPC(GearGroup(0), 100),
        g.Off(GearGroup(0)),
        g.RecallMaxLevel(A),
        g.RecallMinLevel(A),
        g.Up(A),
        g.Down(A),
        g.StepUp(A),
        g.OnAndStepUp(A),
        g.GoToScene(A, 0),
        g.GoToLastActiveLevel(A),
        g.SetMaxLevel(A),
        g.SetMinLevel(A),
        g.SetPowerOnLevel(A),
        g.SetSystemFailureLevel(A),
        g.SetScene(A, 0),
        g.SetShortAddress(A),
        g.AddToGroup(A, 0),
        g.Reset(A),
        g.IdentifyDevice(A),
        g.SetFadeTime(C),
        g.SetFadeTime(GearBroadcast()),
        g.WriteMemoryLocation(1),
        g.EnableWriteMemory(A),
        g.Terminate(),
        g.Initialise(),
        g.Randomise(),
        g.ProgramShortAddress(1),
        c.Activate(C),
        c.Activate(GearBroadcast()),
        c.SetTemporaryWAFDimLevel(B),
        c.SetTemporaryColourTemperature(GearBroadcast()),
        c.StoreColourTemperatureTcLimit(A),
        c.StoreGearFeaturesStatus(A),
        c.CopyReportToTemporary(A),
    ],
)
def test_it_refuses_everything_else(cmd):
    assert not fb.allowed(cmd)


def test_a_refused_command_never_reaches_the_bus():
    _, bus, tx = rig()
    for cmd in (g.DAPC(A, 171), g.RecallMaxLevel(A), g.DAPC(GearBroadcast(), 10), g.Reset(A)):
        with pytest.raises(SystemExit):
            tx.send(cmd)
    assert bus.sent == []


def test_changes_of_light_are_two_seconds_apart_and_off_is_never_held():
    clock, bus, tx = rig()
    tx.send(g.DAPC(A, 100))
    tx.send(g.DAPC(A, 150))
    tx.send(g.DAPC(B, 150))  # The pause is for the room, not for one address.
    tx.dt8(c.Activate(B))
    before = clock.t
    tx.send(g.Off(A))
    assert clock.t - before == pytest.approx(0.16)
    tx.send(g.DAPC(A, 100))  # Off then on is a flash, so a level after an OFF waits too.
    times = [t for t, name, _, _ in bus.sent if name in LIGHT]
    gaps = [b - a for a, b in zip(times, times[1:])]
    assert gaps[0] >= 2 and gaps[1] >= 2 and gaps[2] >= 2
    assert gaps[3] < 2  # The OFF.
    assert gaps[4] >= 2
    # Queries and settings are not held.
    before = clock.t
    tx.send(g.QueryActualLevel(A))
    tx.send(g.DTR0(0))
    assert clock.t - before == pytest.approx(0.32)


def gaps_ok(bus: Bus) -> bool:
    """Every change of light is 2 s after the one before. Only an OFF to one address that is followed
    by a fade read-back (the end of a step), or a broadcast OFF (the end of the run), may be sooner."""
    prev = None
    for i, (t, name, a, _) in enumerate(bus.sent):
        if name not in LIGHT:
            continue
        ends_step = name == "general.Off" and (
            a == 0xFF or [n for _, n, _, _ in bus.sent[i + 1 : i + 3]] == ["general.DTR0", "general.SetFadeTime"]
        )
        if prev is not None and not ends_step and t - prev < fb.MIN_CHANGE_GAP_S:
            return False
        prev = t
    return True


def check_run(bus: Bus):
    """What must hold of any run, however it ended."""
    names = [name for _, name, _, _ in bus.sent]
    levels = [b for _, name, a, b in bus.sent if name == "general.DAPC"]
    assert all(v <= fb.MAX_ARC for v in levels)
    assert gaps_ok(bus)
    for gear in bus.gear:
        assert gear.level == 0
        assert gear.fade_time == 0
        assert gear.fade_rate == 7
        assert gear.extended_fade == 0
    assert "general.Off" in names
    return names


def test_every_step_runs_on_the_fake_bench_and_ends_off_with_no_fade():
    _, bus, tx = rig()
    said: list[str] = []
    results = fb.run_steps(tx, [s.name for s in fb.STEPS], ask=lambda _: "", say=said.append)
    assert [r.get("step") for r in results] == [s.name for s in fb.STEPS]
    assert not any("stopped" in r for r in results)
    names = check_run(bus)
    # Only what is on the list went out, and nothing to a third address.
    for _, name, a, b in bus.sent:
        cmd = frames.decode(a, b, None) if not name.startswith(("colour.", "led.")) else None
        if cmd is not None:
            assert fb.allowed(cmd), name
    assert set(names) <= {
        "general.DAPC", "general.Off", "general.DTR0", "general.DTR1", "general.DTR2",
        "general.EnableDeviceType", "general.SetFadeTime", "general.SetFadeRate",
        "general.SetExtendedFadeTime", "general.QueryActualLevel", "general.QueryStatus",
        "general.QueryFadeTimeFadeRate", "general.QueryExtendedFadeTime", "general.QueryContentDTR0",
        "general.QueryMinLevel", "general.QueryMaxLevel", "general.QueryPhysicalMinimum",
        "colour.SetTemporaryColourTemperature", "colour.SetTemporaryRGBDimLevel", "colour.Activate",
        "colour.QueryColourValue", "colour.QueryColourStatus",
    }  # fmt: skip
    read_back = next(r for r in results if r["step"] == "settings-read-back")
    assert {k: v for k, v in read_back["summary"].items() if k.endswith("_of_20")} == {
        "fade_time_missed_of_20": 0,
        "fade_rate_missed_of_20": 0,
        "extended_fade_missed_of_20": 0,
    }


def test_the_fade_rate_goes_back_as_found_and_no_fade_is_left():
    _, bus, tx = rig()
    bus.gear[0].fade_rate = 3
    bus.gear[0].fade_time = 6
    bus.gear[0].extended_fade = 0x4C  # Thirteen minutes, as a run that died in settings-read-back leaves.
    said: list[str] = []
    fb.run_steps(tx, ["settings-read-back", "level-up"], ask=lambda _: "", say=said.append)
    assert (bus.gear[0].fade_time, bus.gear[0].fade_rate, bus.gear[0].extended_fade) == (0, 3, 0)
    assert bus.gear[0].level == 0
    assert any("found fade time 6 and extended fade 76" in s for s in said)
    # The extended fade was gone before the first level went out.
    names = [n for _, n, _, _ in bus.sent]
    assert names.index("general.SetExtendedFadeTime") < names.index("general.DAPC")


def test_tapes_lit_at_the_start_are_switched_off_first():
    _, bus, tx = rig()
    for gear in bus.gear:
        gear.level = 254
    fb.run_steps(tx, ["level-up"], ask=lambda _: "", say=lambda _: None)
    assert bus.sent[0][1:] == ("general.Off", 0xFF, 0x00)
    assert gaps_ok(bus)


def test_from_off_shows_no_light_before_its_fade():
    _, bus, tx = rig()
    fb.run_steps(tx, ["from-off"], ask=lambda _: "", say=lambda _: None)
    assert [b for _, n, _, b in bus.sent if n == "general.DAPC"] == [fb.HIGH]


def test_an_off_inside_a_step_waits_like_any_change():
    clock, bus, tx = rig()
    bench = fb.Bench(tx, say=lambda _: None)
    bench.level(0, 100)
    bench.off(0)
    times = [t for t, n, _, _ in bus.sent if n in LIGHT]
    assert times[1] - times[0] >= 2


def test_ctrl_c_waits_for_the_frame_in_flight_and_cannot_interrupt_the_stop():
    _, bus, tx = rig()
    names = [s.name for s in fb.STEPS]
    # Find a send-twice frame part way through a run, then press Ctrl-C while it is with the hasseb.
    fb.run_steps(tx, names, ask=lambda _: "", say=lambda _: None)
    at = [i for i, (_, n, _, _) in enumerate(bus.sent) if n == "general.SetFadeTime"][5]
    _, bus, tx = rig()
    bus.during[at] = tx.interrupt
    results = fb.run_steps(tx, names, ask=lambda _: "", say=lambda _: None)
    assert results[-1]["stopped"] == "Ctrl-C"
    assert bus.sent[at][1] == "general.SetFadeTime" and bus.sent[at + 1][1] == "general.Off"
    check_run(bus)
    # While the tapes are being switched off, a second Ctrl-C does nothing.
    tx.closing = True
    tx.interrupt()
    # With no frame in flight and no stop running, it is an ordinary Ctrl-C.
    tx.closing = False
    with pytest.raises(KeyboardInterrupt):
        tx.interrupt()


def test_a_second_ctrl_c_during_the_stop_does_not_leave_a_fade_set():
    _, bus, tx = rig()
    calls = {"n": 0}

    def ask(_: str) -> str:
        calls["n"] += 1
        if calls["n"] == 4:
            # Press again on each of the frames that follow, all through the stop.
            for i in range(len(bus.sent), len(bus.sent) + 40):
                bus.during[i] = tx.interrupt
            raise KeyboardInterrupt
        return ""

    fb.run_steps(tx, [s.name for s in fb.STEPS], ask=ask, say=lambda _: None)
    check_run(bus)


def test_an_off_that_fails_is_tried_again_and_a_lit_tape_is_named():
    _, bus, tx = rig("general.Off", fail_times=2)
    bus.lost = True
    bus.gear[1].level = 170
    said: list[str] = []
    fb.make_safe(tx, {}, said.append)
    assert [n for _, n, _, _ in bus.sent[:3]] == ["general.Off"] * 3
    assert all(g_.level == 0 for g_ in bus.gear)
    assert "address 1: off" in said
    # Every OFF fails: the script says so plainly.
    _, bus, tx = rig("general.Off")
    bus.lost = True
    bus.gear[1].level = 170
    said = []
    fb.make_safe(tx, {}, said.append)
    assert len([1 for _, n, _, _ in bus.sent if n == "general.Off"]) == 5
    assert any("address 1: level reads 170" in s and "24 V" in s for s in said)
    assert "address 0: off" in said


def test_one_silent_query_is_passed_over_and_two_end_the_run():
    _, bus, tx = rig("general.QueryActualLevel", fail_times=1)
    results = fb.run_steps(tx, ["level-up"], ask=lambda _: "", say=lambda _: None)
    assert "stopped" not in results[-1]
    assert results[0]["summary"]["before"]["level"] == "timeout"
    _, bus, tx = rig("general.QueryStatus general.QueryActualLevel colour.QueryColourStatus")
    results = fb.run_steps(tx, ["level-up"], ask=lambda _: "", say=lambda _: None)
    assert "did not report" in results[-1]["stopped"]
    assert results[-1]["during"] == "level-up"
    assert all(g_.level == 0 and g_.fade_time == 0 for g_ in bus.gear)


def test_results_are_saved_after_each_step_and_when_the_run_is_cut_short():
    _, bus, tx = rig()
    saved: list[list[str]] = []
    calls = {"n": 0}

    def ask(_: str) -> str:
        calls["n"] += 1
        if calls["n"] == 4:  # "What did you see?" of the second step.
            raise EOFError
        return "a fade"

    results = fb.run_steps(
        tx, ["level-up", "to-off", "tc-fade"], ask=ask, say=lambda _: None,
        save=lambda r: saved.append([f"{x.get('step')}:{x.get('saw')}" for x in r]),
    )  # fmt: skip
    assert saved == [
        ["level-up:"],
        ["level-up:a fade"],
        ["level-up:a fade", "to-off:"],
        ["level-up:a fade", "to-off:"],
    ]
    assert [r["step"] for r in results] == ["level-up", "to-off"]
    check_run(bus)


def test_the_hasseb_unplugged_ends_the_run_with_its_results_kept():
    _, bus, tx = rig()
    saved = []

    def gone():
        raise OSError("read error")

    bus.during[60] = gone
    results = fb.run_steps(tx, ["level-up", "to-off"], ask=lambda _: "", say=lambda _: None, save=saved.append)
    assert results[-1]["stopped"] == "read error"
    assert saved[-1] is results


def test_channel_levels_answer_in_one_byte_and_colour_temperature_in_two():
    _, bus, tx = rig()
    bench = fb.Bench(tx, say=lambda _: None)
    bench.light(1, fb.RED, 100)
    assert bench.colour_value(1, 9) == 254
    assert bench.colour_value(1, 11) == 0
    bench.light(0, 300, 100)
    assert bench.colour_value(0, 2) == 300
    assert bench.colour_value(0, 226) == 300


@pytest.mark.parametrize("ending", ["timeout", "ctrl-c", "quit", "bug"])
def test_any_ending_leaves_the_tapes_off_with_no_fade(ending):
    _, bus, tx = rig("colour.Activate" if ending == "timeout" else None)
    calls = {"n": 0}

    def ask(prompt: str) -> str:
        calls["n"] += 1
        if ending == "ctrl-c" and calls["n"] == 4:
            raise KeyboardInterrupt
        if ending == "quit" and calls["n"] == 5:
            return "q"
        if ending == "bug" and calls["n"] == 4:
            tx.send(g.RecallMaxLevel(A))  # A step that tried something off the list.
        return ""

    def run():
        return fb.run_steps(tx, [s.name for s in fb.STEPS], ask=ask, say=lambda _: None)

    if ending == "bug":
        with pytest.raises(SystemExit):
            run()
    else:
        results = run()
        if ending != "quit":
            assert "stopped" in results[-1]
    if ending == "timeout":
        # The hasseb went silent on ACTIVATE. The stop still went out, and the fades are back.
        for gear in bus.gear:
            assert gear.level == 0 and gear.fade_time == 0
    else:
        check_run(bus)


def test_a_fade_time_that_does_not_read_back_stops_the_run():
    _, bus, tx = rig()
    real = bus.gear[0].handle

    def deaf(n, a, b):
        return None if n == "general.SetFadeTime" and bus.gear[0].dtr[0] == fb.FADE_4S else real(n, a, b)

    bus.gear[0].handle = deaf
    results = fb.run_steps(tx, ["level-up"], ask=lambda _: "", say=lambda _: None)
    assert "read back" in results[-1]["stopped"]
    # The fade never started: the only level sent was the starting one.
    assert [b for _, name, _, b in bus.sent if name == "general.DAPC"] == [fb.LOW]
    assert bus.gear[0].level == 0


def test_summary_reads_a_fade_from_the_answers():
    samples = [
        {"t": None, "what": "before", "value": {"level": 120, "status": 0x04}},
        {"t": 0.1, "what": "sent", "value": "level 170"},
        {"t": 0.2, "what": "level", "value": 120},
        {"t": 0.4, "what": "status", "value": 0x14},
        {"t": 0.6, "what": "level", "value": 130},
        {"t": 0.8, "what": "colour_2", "value": 400},
        {"t": 3.9, "what": "status", "value": 0x14},
        {"t": 4.1, "what": "level", "value": 170},
        {"t": 4.3, "what": "status", "value": 0x04},
        {"t": 4.4, "what": "colour_2", "value": 160},
        {"t": 4.5, "what": "level", "value": 170},
        {"t": 4.6, "what": "level", "value": "none"},
        {"t": 4.7, "what": "level", "value": 255},
    ]
    assert fb.summary(samples) == {
        "before": {"level": 120, "status": 0x04},
        "level_readings": 4,
        "level_last": 170,
        "level_first_moved_s": 0.6,
        "level_settled_s": 4.1,
        "distinct_levels": 3,
        "fade_bit_first_s": 0.4,
        "fade_bit_last_s": 3.9,
        "colour_2": {"first": 400, "last": 160, "distinct": 2},
    }
    assert fb.summary([])["level_readings"] == 0


def test_summary_tells_a_jump_from_a_command_that_did_nothing():
    def run(readings):
        before = {"t": None, "what": "before", "value": {"level": 120, "status": 0x04}}
        return fb.summary([before] + [{"t": 0.3 * (i + 1), "what": "level", "value": v} for i, v in enumerate(readings)])

    jump = run([170, 170, 170])
    assert (jump["level_first_moved_s"], jump["level_settled_s"], jump["distinct_levels"]) == (0.3, 0.3, 2)
    nothing = run([120, 120, 120])
    assert (nothing["level_first_moved_s"], nothing["level_settled_s"], nothing["distinct_levels"]) == (None, None, 1)
    # A fade to off: when the lamp-on bit cleared.
    off = fb.summary([
        {"t": None, "what": "before", "value": {"level": 170, "status": 0x04}},
        {"t": 0.5, "what": "status", "value": 0x14},
        {"t": 4.2, "what": "status", "value": 0x00},
    ])  # fmt: skip
    assert off["lamp_off_s"] == 4.2
