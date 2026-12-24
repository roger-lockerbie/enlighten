"""The 5C tool: its list of commands, the level cap, the pause between changes of light, that a scene is
recalled only when its levels are known, and that the driver ends off with its settings as they were
found. It goes round the governor, so these limits are all there is."""

from __future__ import annotations

import json

import pytest
from dali.address import GearBroadcast, GearGroup, GearShort
from dali.gear import colour as c
from dali.gear import general as g

from server import fake
from server.tests import test_fade_bench as tfb
from tools import bench_5c as b5
from tools import fade_bench as fb

A, B, F = GearShort(0), GearShort(1), GearShort(6)
G15 = GearGroup(15)
NAMES = [s.name for s in b5.STEPS]


def rig(light_type: str = "5C", fail_on: str | None = None, fail_times: int = 10**9):
    clock = tfb.Clock()
    bus = tfb.Bus(clock, fail_on, fail_times)
    bus.gear = fake.bench(light_type=light_type)
    bus.bus = fake.FakeBus(bus.gear)
    return clock, bus, b5.Sender(bus, clock.now, clock.sleep)


def run(tx, names=NAMES, answers=lambda _: "", said=None):
    return b5.run_steps(tx, names, ask=answers, say=(said.append if said is not None else lambda _: None))


def held(bus):
    return [(x.level, x.fade_time, x.groups, tuple(x.scenes)) for x in bus.gear]


@pytest.mark.parametrize(
    "cmd",
    [
        g.QueryActualLevel(A), g.QuerySceneLevel(B, 13), g.ReadMemoryLocation(B), g.DTR0(5), g.DTR1(0),
        g.DAPC(B, b5.MAX_ARC), g.DAPC(GearShort(5), 0), g.Off(B), g.Off(GearBroadcast()), g.SetFadeTime(B),
        g.SetFadeTime(G15), g.SetScene(B, 13), g.GoToScene(G15, 14), g.AddToGroup(B, 15), g.RemoveFromGroup(B, 15),
    ],
)  # fmt: skip
def test_it_sends_what_is_on_its_list(cmd):
    assert b5.allowed(cmd)


@pytest.mark.parametrize(
    "cmd",
    [
        g.DAPC(B, b5.MAX_ARC + 1), g.DAPC(B, 255), g.DAPC(A, 10), g.DAPC(F, 10), g.DAPC(G15, 10),
        g.DAPC(GearBroadcast(), 10), g.Off(A), g.Off(G15), g.SetFadeTime(A), g.SetFadeTime(GearBroadcast()),
        g.SetScene(B, 0), g.SetScene(A, 13), g.SetScene(G15, 13), g.GoToScene(G15, 0), g.GoToScene(B, 13),
        g.GoToScene(GearGroup(0), 13), g.GoToScene(GearBroadcast(), 13), g.AddToGroup(B, 0), g.AddToGroup(A, 15),
        g.RemoveFromGroup(B, 3), g.RecallMaxLevel(B), g.Up(B), g.StepUp(B), g.Reset(B), g.SetMaxLevel(B),
        g.SetPowerOnLevel(B), g.SetShortAddress(B), g.Initialise(), g.WriteMemoryLocation(1), g.EnableWriteMemory(B),
        c.Activate(B), c.SetTemporaryRGBDimLevel(B),
    ],
)  # fmt: skip
def test_it_refuses_the_rest(cmd):
    assert not b5.allowed(cmd)
    _, bus, tx = rig()
    with pytest.raises(SystemExit):
        tx.send(cmd)
    assert bus.sent == []


def test_a_scene_is_recalled_only_once_this_run_has_read_its_levels_back():
    _, bus, tx = rig()
    for gear in bus.gear[1:]:
        gear.scenes[13] = 254
        gear.groups = 1 << 15
    bench = b5.Bench(tx, lambda _: None)
    with pytest.raises(SystemExit):
        tx.send(g.GoToScene(G15, 13))
    bench.store(13, b5.FIRST)
    tx.send(g.GoToScene(G15, 13))
    assert [x.level for x in bus.gear[1:]] == list(b5.FIRST)
    # A new value that has not been read back is not known.
    tx.send(g.DTR0(100))
    tx.send(g.SetScene(B, 13))
    with pytest.raises(SystemExit):
        tx.send(g.GoToScene(G15, 13))


def test_a_full_run_ends_off_with_everything_as_it_was_found():
    _, bus, tx = rig()
    bus.gear[2].scenes[13], bus.gear[4].scenes[14] = 77, 200
    bus.gear[3].groups = (1 << 15) | 1
    before = [(x.groups, tuple(x.scenes)) for x in bus.gear]
    results = run(tx)
    assert [r["step"] for r in results] == NAMES
    assert [(x.groups, tuple(x.scenes)) for x in bus.gear] == before
    assert all(level == 0 and fade == 0 for level, fade, _, _ in held(bus))
    assert results[1]["sent"]["levels_1"]["frames"] == 5
    assert results[1]["sent"]["scene_1"]["frames"] == 1
    assert results[1]["sent"]["scene_1"]["seconds"] < results[1]["sent"]["levels_1"]["seconds"]


def test_no_level_passes_the_cap_and_changes_are_two_seconds_apart():
    clock, bus, tx = rig()
    peaks: list[int] = []
    sleep, clock_sleep = clock.sleep, []
    tx.sleep = lambda s: (clock_sleep.append(s), sleep(s))
    deliver = bus.bus.deliver

    def watch(a, b):
        out = deliver(a, b)
        peaks.append(max(x.level for x in bus.gear))
        return out

    bus.bus.deliver = watch
    run(tx)
    assert max(peaks) == b5.MAX_ARC
    # Levels closer than two seconds are parts of one colour: each goes to a different output.
    changes = [(t, name, a) for t, name, a, _ in bus.sent if name in ("general.DAPC", "general.GoToScene")]
    burst: list[int] = []
    last = -10.0
    for t, name, a in changes:
        if t - last >= fb.MIN_CHANGE_GAP_S:
            burst = []
        assert a not in burst
        assert name == "general.DAPC" or burst == []
        burst.append(a)
        last = t


def test_the_outputs_that_rise_go_first_as_the_app_sends_them():
    _, bus, tx = rig()
    b = b5.Bench(tx, say=lambda _: None)
    b.levels(b5.FIRST)
    assert [a >> 1 for _, name, a, _ in bus.sent if name == "general.DAPC"] == [3, 5, 2]
    bus.sent.clear()
    b.levels(b5.SECOND)
    # FIRST to SECOND: up 170, up 120, up 50, down 120, down 170.
    assert [a >> 1 for _, name, a, _ in bus.sent if name == "general.DAPC"] == [1, 4, 2, 5, 3]


def test_an_extended_fade_left_from_before_is_cleared():
    _, bus, tx = rig()
    for x in bus.gear:
        x.extended_fade = 0x12
    run(tx, NAMES[:1])
    assert [x.extended_fade for x in bus.gear][1:] == [0] * 5


def test_an_extended_fade_that_does_not_clear_ends_the_run():
    _, bus, tx = rig(fail_on="general.QueryExtendedFadeTime")
    with pytest.raises(fb.Stopped):
        b5.prepare(tx, b5.Found(), say=lambda _: None)


def test_it_stops_when_tape_b_is_in_c5():
    _, bus, tx = rig("C5")
    said: list[str] = []
    results = run(tx, said=said)
    assert "5C needs 6" in str(results[0]["stopped"])
    assert not any(name == "general.DAPC" for _, name, _, _ in bus.sent)
    assert all(x.level == 0 for x in bus.gear)


def test_it_stops_when_tape_a_would_hear_the_group():
    _, bus, tx = rig()
    bus.gear[0].groups = 1 << 15
    results = run(tx)
    assert "tape A is in group 15" in str(results[0]["stopped"])
    assert bus.gear[0].groups == 1 << 15


@pytest.mark.parametrize("at", [40, 90, 150, 220])
def test_ctrl_c_ends_off_and_puts_the_settings_back(at):
    _, bus, tx = rig()
    bus.gear[1].scenes[13] = 60
    before = [(x.groups, tuple(x.scenes)) for x in bus.gear]
    bus.during[at] = tx.interrupt
    results = run(tx)
    assert results[-1]["stopped"] == "Ctrl-C"
    assert [(x.groups, tuple(x.scenes)) for x in bus.gear] == before
    assert all(level == 0 and fade == 0 for level, fade, _, _ in held(bus))


def test_a_frame_the_hasseb_does_not_report_ends_the_run_off():
    _, bus, tx = rig(fail_on="general.GoToScene")
    results = run(tx)
    assert "GoToScene" in str(results[-1]["stopped"])
    assert all(level == 0 and fade == 0 for level, fade, _, _ in held(bus))


def test_a_step_can_be_seen_again_skipped_or_stopped_at():
    _, bus, tx = rig()
    answers = iter(["", "r", "", "all five", "s", "q"])
    results = run(tx, answers=lambda _: next(answers))
    assert results[0]["saw"] == "all five"
    assert results[1] == {"step": "scene-or-levels", "skipped": True}
    assert len(results) == 2
    lit = [a for _, name, a, b in bus.sent if name == "general.DAPC" and b == 150]
    assert lit == [2, 4, 6, 8, 10] * 2


def test_the_command_line(tmp_path, capsys, monkeypatch):
    assert b5.main(["--list"]) == 0
    assert "outputs" in capsys.readouterr().out
    assert b5.main(["--step", "nope"]) == 2
    old = tmp_path / "old.json"
    old.write_text("{}")
    assert b5.main(["--json", str(old)]) == 2
    monkeypatch.setattr(b5.hb, "open_real", lambda: None)
    new = tmp_path / "new.json"
    assert b5.main(["--json", str(new)]) == 1
    assert not new.exists()
    assert json.loads(old.read_text()) == {}
