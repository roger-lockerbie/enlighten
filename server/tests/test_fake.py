"""The fake bench: the drivers as measured (docs/research/da5-l.md), the light type and address buttons on
tape B's driver, and the quirks the e2e tests use to make the fake differ from the simulator."""

from __future__ import annotations

import pytest
from dali.address import GearBroadcast, GearGroup, GearShort
from dali.command import Command
from dali.gear import colour as c
from dali.gear import general as g
from dali.gear import led

from server import fake

A, B = GearShort(0), GearShort(1)
ALL = GearBroadcast()
FRAMING = "framing error"


class Rig:
    """The fake bus, spoken to in python-dali commands."""

    def __init__(self, light_type: str = "C5", unaddressed: bool = False):
        self.bus = fake.FakeBus(fake.bench(None, unaddressed, light_type))

    def tx(self, cmd: Command) -> int | str | None:
        a, b = cmd.frame.as_byte_sequence
        for _ in range(2 if cmd.sendtwice else 1):
            count, answer = self.bus.deliver(a, b)
        return FRAMING if count > 1 else answer

    def dt8(self, cmd: Command) -> int | str | None:
        self.tx(g.EnableDeviceType(8))
        return self.tx(cmd)

    def types(self, a: GearShort) -> list[int | str | None]:
        first = self.tx(g.QueryDeviceType(a))
        if first != 255:
            return [first]
        out = []
        while (t := self.tx(g.QueryNextDeviceType(a))) != 254:
            out.append(t)
        return out

    def tc(self, a: GearShort, mirek: int) -> None:
        self.tx(g.DTR0(mirek & 0xFF))
        self.tx(g.DTR1(mirek >> 8))
        self.dt8(c.SetTemporaryColourTemperature(a))

    def rgb(self, a: GearShort, *levels: int) -> None:
        for load, v in zip((g.DTR0, g.DTR1, g.DTR2), levels):
            self.tx(load(v))
        self.dt8(c.SetTemporaryRGBDimLevel(a))

    def value(self, a: GearShort, selector: int) -> int | str | None:
        self.tx(g.DTR0(selector))
        return self.dt8(c.QueryColourValue(a))

    def mirek(self, a: GearShort, selector: int = 2) -> int:
        high = self.value(a, selector)
        low = self.tx(g.QueryContentDTR0(a))
        assert isinstance(high, int) and isinstance(low, int)
        return high << 8 | low

    def bank0(self, a: GearShort) -> list[int | str | None]:
        """The whole bank in a run of reads, as tools/read_as_shipped.py reads it."""
        self.tx(g.DTR1(0))
        self.tx(g.DTR0(0))
        return [self.tx(g.ReadMemoryLocation(a)) for _ in range(28)]

    def levels(self) -> list[int]:
        return [x.level for x in self.bus.gear]

    def shorts(self) -> list[int | None]:
        return [x.short for x in self.bus.gear]


# The drivers as measured ---------------------------------------------------------------------------


@pytest.mark.parametrize(("a", "features", "mirek"), [(A, 2, 400), (B, 98, 304)])
def test_c2_and_c5_report_what_the_drivers_did(a: GearShort, features: int, mirek: int) -> None:
    r = Rig()
    assert r.types(a) == [6, 8]
    assert r.dt8(c.QueryColourTypeFeatures(a)) == features
    assert [r.mirek(a, s) for s in (128, 129, 130, 131)] == [160, 160, 400, 400]
    assert r.mirek(a) == mirek
    assert r.dt8(c.QueryColourStatus(a)) == 32
    assert [r.value(a, s) for s in range(233, 239)] == [255] * 6
    assert r.tx(g.QueryPhysicalMinimum(a)) == 1
    assert r.tx(g.QueryMinLevel(a)) == 1
    assert r.tx(g.QueryOperatingMode(a)) == 0
    r.tx(g.EnableDeviceType(6))
    assert r.tx(led.QueryMinFastFadeTime(a)) == 1


def test_next_device_type_answers_only_in_an_unbroken_run() -> None:
    r = Rig()
    assert r.tx(g.QueryNextDeviceType(A)) is None
    assert r.tx(g.QueryNextDeviceType(A)) is None
    r.tx(g.QueryDeviceType(A))
    assert r.tx(g.QueryNextDeviceType(A)) == 6
    r.tx(g.DTR0(0))
    assert r.tx(g.QueryNextDeviceType(A)) is None


def test_c5_lights_one_side_at_a_time() -> None:
    r = Rig()
    b = r.bus.gear[1]
    r.rgb(B, 254, 0, 10)
    # Loaded and not activated: the status names the colours, and the light is still the whites.
    assert r.dt8(c.QueryColourStatus(B)) == 128
    assert r.value(B, 240) == 32
    assert b.side == fake.TC
    r.dt8(c.Activate(B))
    assert b.side == fake.RGB
    assert [r.value(B, s) for s in range(9, 15)] == [254, 0, 10, 255, 255, 255]
    # A level carries a loaded colour with it, and the whites put the colours out.
    r.tc(B, 250)
    r.tx(g.DAPC(B, 100))
    assert (b.side, b.level) == (fake.TC, 100)
    assert r.mirek(B) == 250
    assert r.dt8(c.QueryColourStatus(B)) == 32


def test_a_colour_of_no_change_still_changes_the_side() -> None:
    r = Rig()
    b = r.bus.gear[1]
    r.rgb(B, 254, 0, 0)
    r.dt8(c.Activate(B))
    r.tc(B, 0xFFFF)
    r.dt8(c.Activate(B))
    assert (b.side, b.mirek) == (fake.TC, 304)
    r.rgb(B, 255, 255, 255)
    r.dt8(c.Activate(B))
    assert (b.side, b.channel_levels) == (fake.RGB, [254, 0, 0])


def test_c5_ignores_a_waf_load_and_c2_ignores_an_rgb_load() -> None:
    r = Rig()
    r.dt8(c.SetTemporaryWAFDimLevel(B))
    assert r.bus.gear[1].loaded is None
    r.rgb(A, 254, 0, 0)
    assert r.bus.gear[0].loaded is None


def test_memory_bank_0_reads_as_the_drivers_did() -> None:
    r = Rig()
    for a, driver in ((A, 1), (B, 2)):
        assert r.bank0(a) == [
            26, None, 1, 6, 88, 35, 50, 168, 252, 2, 1,
            0, 0, 0, 0, 0, 0, 0, driver,
            1, 0, 8, 8, 255, 0, 1, 0, None,
        ]  # fmt: skip
    r.tx(g.DTR1(1))
    r.tx(g.DTR0(2))
    assert r.tx(g.ReadMemoryLocation(A)) is None


# 5C ------------------------------------------------------------------------------------------------


def test_5c_is_five_plain_dimmers_in_a_row() -> None:
    r = Rig("5C")
    assert r.shorts() == [0, 1, 2, 3, 4, 5]
    for n in range(1, 6):
        a = GearShort(n)
        assert r.types(a) == [6]
        # One type is the whole answer, so there is no next one to ask for.
        assert r.tx(g.QueryNextDeviceType(a)) is None
        bank = r.bank0(a)
        assert (bank[0x12], bank[0x19], bank[0x1A]) == (2, 1, n - 1)
        assert r.tx(g.QueryOperatingMode(a)) == 0


def test_5c_ignores_every_colour_command_and_still_dims() -> None:
    r = Rig("5C")
    queries = (
        c.QueryGearFeaturesStatus, c.QueryColourStatus, c.QueryColourTypeFeatures, c.QueryColourValue,
        c.QueryRBGWAFControl, c.QueryAssignedColour, c.QueryExtendedVersionNumber,
    )  # fmt: skip
    for q in queries:
        assert r.dt8(q(B)) is None, q.__name__
    before = r.bus.gear[1]
    r.tc(B, 200)
    r.rgb(B, 1, 2, 3)
    r.dt8(c.Activate(B))
    r.tx(g.DTR2(0))
    r.dt8(c.StoreColourTemperatureTcLimit(B))
    assert (before.loaded, before.mirek, before.tc_limits[0], before.dtr) == (None, 304, 160, [1, 2, 0])
    # Device type 6 and the level commands work as on any dimmer.
    r.tx(g.EnableDeviceType(6))
    assert r.tx(led.QueryDimmingCurve(B)) == 0
    r.tx(g.DAPC(B, 100))
    assert r.levels() == [0, 100, 0, 0, 0, 0]


def test_5c_outputs_answer_to_a_group_by_level_and_by_scene() -> None:
    r = Rig("5C")
    for n in range(1, 6):
        r.tx(g.AddToGroup(GearShort(n), 2))
        r.tx(g.DTR0(n * 10))
        r.tx(g.SetScene(GearShort(n), 3))
    r.tx(g.DAPC(GearGroup(2), 100))
    assert r.levels() == [0, 100, 100, 100, 100, 100]
    r.tx(g.GoToScene(GearGroup(2), 3))
    assert r.levels() == [0, 10, 20, 30, 40, 50]
    # Every output holds the scene to its own MAX LEVEL.
    r.tx(g.DTR0(25))
    r.tx(g.SetMaxLevel(GearGroup(2)))
    r.tx(g.GoToScene(GearGroup(2), 3))
    assert r.levels() == [0, 10, 20, 25, 25, 25]
    r.tx(g.Off(GearGroup(2)))
    assert r.levels() == [0] * 6


@pytest.mark.parametrize("light_type", fake.LIGHT_TYPES)
def test_reset_keeps_the_light_type_the_address_and_the_colour(light_type: str) -> None:
    r = Rig(light_type)
    r.rgb(B, 200, 0, 0)
    r.dt8(c.Activate(B))
    r.tx(g.DTR0(150))
    r.tx(g.SetMaxLevel(B))
    r.tx(g.SetScene(B, 0))
    types, bank, side = r.types(B), r.bank0(B), r.bus.gear[1].side
    last = r.bus.gear[-1]
    shorts = r.shorts()
    r.tx(g.Reset(ALL))
    assert (r.types(B), r.bank0(B), r.bus.gear[1].side) == (types, bank, side)
    assert r.bus.gear[-1] is last and r.shorts() == shorts
    assert set(r.levels()) == {254}
    assert r.tx(g.QueryMaxLevel(B)) == 254
    assert r.tx(g.QuerySceneLevel(B, 0)) == 255


# The buttons ---------------------------------------------------------------------------------------


def test_a_change_of_light_type_resets_the_driver_each_way() -> None:
    r = Rig()
    r.tx(g.DTR0(0))
    r.tx(g.SetPowerOnLevel(ALL))
    r.tx(g.SetSystemFailureLevel(ALL))
    r.tx(g.DTR0(180))
    r.tx(g.SetMaxLevel(ALL))
    r.tx(g.AddToGroup(ALL, 1))
    for light_type, count in (("5C", 5), ("C5", 1)):
        said = r.bus.buttons(f"light-type {light_type}")
        assert said is not None and light_type in said
        mine = [x for x in r.bus.gear if x.driver == fake.TAPE_B]
        assert len(mine) == count
        for x in mine:
            assert (x.short, x.level, x.max_level, x.power_on, x.system_failure) == (None, 254, 254, 254, 254)
            assert x.groups == 0
        assert r.tx(g.QueryControlGearPresent(B)) is None
        # Tape A's driver is left alone.
        assert (r.bus.gear[0].max_level, r.bus.gear[0].power_on, r.bus.gear[0].groups) == (180, 0, 2)
    # Back in C5 it is lit on red, green and blue.
    assert (mine[0].side, mine[0].channel_levels) == (fake.RGB, [254] * 3)


def test_missing_short_address_is_a_yes_from_one_and_a_framing_error_from_several() -> None:
    r = Rig()
    assert r.tx(g.QueryMissingShortAddress(ALL)) is None
    r.bus.buttons("light-type 5C")
    assert r.tx(g.QueryMissingShortAddress(ALL)) == FRAMING
    r.bus.buttons("address 1")
    assert r.tx(g.QueryMissingShortAddress(ALL)) is None
    r.bus.buttons("light-type C5")
    assert r.tx(g.QueryMissingShortAddress(ALL)) == 255


def test_the_address_is_one_or_the_first_of_five() -> None:
    r = Rig()
    r.bus.buttons("address 7")
    assert r.shorts() == [0, 7]
    r.bus.buttons("light-type 5c")
    r.bus.buttons("address 59")
    assert r.shorts() == [0, 59, 60, 61, 62, 63]
    # On an address another driver has, both answer.
    r.bus.buttons("address 0")
    assert r.tx(g.QueryActualLevel(A)) == FRAMING


def test_setting_the_address_changes_nothing_else() -> None:
    r = Rig("5C")
    r.tx(g.DAPC(GearShort(2), 90))
    r.tx(g.AddToGroup(GearShort(2), 4))
    r.bus.buttons("address 10")
    assert (r.bus.gear[2].short, r.bus.gear[2].level, r.bus.gear[2].groups) == (11, 90, 16)


@pytest.mark.parametrize(
    "line",
    ["light-type", "light-type C2", "light-type 5C now", "address", "address -1", "address 60", "address x", "address 1 2"],
)
def test_a_line_the_buttons_cannot_do_changes_nothing(line: str) -> None:
    r = Rig("5C")
    before = list(r.bus.gear)
    said = r.bus.buttons(line)
    assert said is not None and " takes " in said
    assert r.bus.gear == before and r.shorts() == [0, 1, 2, 3, 4, 5]


def test_the_light_type_it_is_in_already_is_no_change() -> None:
    r = Rig()
    said = r.bus.buttons("light-type C5")
    assert said is not None and said.endswith("already")
    assert r.shorts() == [0, 1] and r.levels() == [0, 0]


def test_other_lines_are_not_for_the_buttons() -> None:
    assert Rig().bus.buttons("hello") is None


def test_a_driver_with_no_address_beside_tape_b_is_left_alone() -> None:
    r = Rig(unaddressed=True)
    r.bus.buttons("light-type 5C")
    r.bus.buttons("address 1")
    assert r.shorts() == [0, 1, 2, 3, 4, 5, None]


# The quirks ----------------------------------------------------------------------------------------


def test_max_level_quirk_ignores_set_max_level_on_tape_bs_driver_only() -> None:
    a, b = fake.bench("max-level")
    for x in (a, b):
        x.dtr[0] = 150
        x.handle("general.SetMaxLevel", (x.short or 0) << 1 | 1, 0x2A)
    assert a.max_level == 150
    assert b.max_level == 254
    assert b.handle("general.QueryMaxLevel", 3, 0xA1) == 254


def test_the_quirk_survives_a_reset_and_a_change_of_light_type() -> None:
    bus = fake.FakeBus(fake.bench("max-level"))
    bus.gear[1].handle("general.Reset", 3, 0x20)
    assert bus.gear[1].ignores_max
    bus.buttons("light-type 5C")
    assert [x.ignores_max for x in bus.gear] == [False, True, True, True, True, True]


def test_the_quirk_is_offered_on_the_command_line() -> None:
    assert "max-level" in fake.QUIRKS
