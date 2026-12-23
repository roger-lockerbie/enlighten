"""A fake hasseb and a small gear model, for CI and the "demo hardware" start option.

The fake device speaks the firmware 2.x reports (idle reports, sequence numbers, send-twice done by the
device). The gear is our own small model of the bench as measured (docs/research/da5-l.md): tape A's
DA5-L in C2 at address 0, colour temperature only, and tape B's at address 1 in C5, colour temperature
beside three RGB channels with one side lit at a time. Tape B's driver can be put in 5C, where it is
five plain dimmers at five addresses in a row. `FakeBus.buttons` does what the driver's two buttons do.

It is not the simulator in the app: level changes happen at once, with no fades, so a fade set on the
demo bench shows as a divergence in Both.

Commands are recognised by python-dali's class names (a run-time use of python-dali, nothing copied).

Known simplifications, none of which a test relies on: there is no 300 ms deaf time after RESET, no
fades, no power or bus failure, a scene holds a level and no colour, and memory banks other than bank 0
are absent.
"""

from __future__ import annotations

import random
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable

from dali.command import Command

from . import frames
from .hasseb import CMD_SEND, CMD_VERSION, PREAMBLE, TIMEOUT_TWICE_S, TWICE_DONE_S

MASK = 0xFF
MASK16 = 0xFFFF
YES = 0xFF
# The two colour types, as QUERY COLOUR STATUS gives them: the whites, and the RGB channels.
TC, RGB = 0x20, 0x80

QUIRKS = ("level-offset", "slow", "wrong-sequence", "no-answer", "max-level")

# The light types tape B's driver is used in. The driver has others, which the bench does not use.
LIGHT_TYPES = ("C5", "5C")
OUTPUTS_5C = 5
TAPE_A, TAPE_B, EXTRA = 1, 2, 3


def bank0(driver: int, output: int) -> list[int | None]:
    """Memory bank 0, read only, as both drivers read on the bench. None is a location that does not answer.

    The identification number is made up: one number for each driver, the same at all five outputs in 5C.
    """
    return [
        26, None, 1,
        6, 88, 35, 50, 168, 252,  # GTIN
        2, 1,  # firmware 2.1
        0, 0, 0, 0, 0, 0, 0, driver,  # identification number, a placeholder
        1, 0,  # hardware 1.0
        8, 8, 255,  # parts 101 and 102 at version 2.0, no part 103
        0, 1,  # no control devices, and one gear: it says one even in 5C
        output,
    ]  # fmt: skip


# What RESET leaves as it was: which gear this is, its address, the DTRs and the colour lit (dali.md section 5).
KEPT_BY_RESET = (
    "short", "light_type", "driver", "output", "level_offset", "ignores_max", "dtr", "side", "mirek", "channel_levels",
)  # fmt: skip


@dataclass
class Gear:
    """What answers at one address: a whole DA5-L in C2 or C5, one of its five outputs in 5C.

    Levels are arc levels 0 to 254.
    """

    short: int | None
    light_type: str
    driver: int
    output: int = 0
    level_offset: bool = False
    # The max-level quirk: SET MAX LEVEL is ignored, so the read-back does not match the ceiling.
    ignores_max: bool = False
    physical_minimum: int = 1
    level: int = 0
    last_active: int = 254
    min_level: int = 1
    max_level: int = 254
    power_on: int = 254
    system_failure: int = 254
    fade_time: int = 0
    fade_rate: int = 7
    extended_fade: int = 0
    groups: int = 0
    scenes: list[int] = field(default_factory=lambda: [MASK] * 16)
    dtr: list[int] = field(default_factory=lambda: [0, 0, 0])
    # The colour type lit. C5 lights its whites or its colours, never both.
    side: int = TC
    mirek: int = 400
    # Coolest, warmest, physical coolest, physical warmest.
    tc_limits: list[int] = field(default_factory=lambda: [160, 400, 160, 400])
    channel_levels: list[int] = field(default_factory=lambda: [MASK] * 3)
    # The colour type of the temporary colour, None with none loaded.
    loaded: int | None = None
    temp_tc: int = MASK16
    temp_channels: list[int] = field(default_factory=lambda: [MASK] * 3)
    rgbwaf_control: int = 192
    gear_features: int = 1
    initialised: bool = False
    withdrawn: bool = False
    random_address: int = 0xFFFFFF
    search: list[int] = field(default_factory=lambda: [0xFF, 0xFF, 0xFF])
    walk: list[int] = field(default_factory=list)
    walk_ok: bool = False
    temp_control: int | None = None

    def __post_init__(self) -> None:
        self.rng = random.Random(self.driver * OUTPUTS_5C + self.output)

    @property
    def types(self) -> tuple[int, ...]:
        """Device types. In 5C each output is LED gear only. In C2 and C5 the driver has colour control too."""
        return (6,) if self.light_type == "5C" else (6, 8)

    @property
    def channels(self) -> int:
        return 3 if self.light_type == "C5" else 0

    def hears(self, a: int) -> bool:
        if a >= 0xFE:
            return True
        if a in (0xFC, 0xFD):
            return self.short is None
        if a < 0x80:
            return self.short == a >> 1
        if a < 0xA0:
            return bool(self.groups & (1 << ((a >> 1) & 0x0F)))
        return False

    def clamp(self, level: int) -> int:
        if level == 0:
            return 0
        return max(self.min_level, min(self.max_level, level))

    def set_level(self, level: int) -> None:
        self.level = self.clamp(level)
        if self.level > 0:
            self.last_active = self.level
        if self.loaded is not None and self.gear_features & 1:
            self.activate()

    def activate(self) -> None:
        # "No change" values (65535, and 255 for a channel) still change the side lit, as tape B's driver did.
        if self.loaded == TC and self.temp_tc != MASK16:
            self.mirek = max(self.tc_limits[0], min(self.tc_limits[1], self.temp_tc))
        elif self.loaded == RGB:
            self.channel_levels = [
                old if new == MASK else new for old, new in zip(self.channel_levels, self.temp_channels)
            ]
        if self.loaded is not None:
            self.side = self.loaded
        if self.temp_control is not None:
            self.rgbwaf_control = self.temp_control
        self.loaded = None
        self.temp_control = None

    def reset(self) -> None:
        kept = {k: getattr(self, k) for k in KEPT_BY_RESET}
        self.__dict__.update(Gear(**kept, level=254).__dict__)

    def search_address(self) -> int:
        return (self.search[0] << 16) | (self.search[1] << 8) | self.search[2]

    def colour_value(self, selector: int) -> int:
        def sixteen(v: int) -> int:
            self.dtr[0] = v & 0xFF
            return (v >> 8) & 0xFF

        if selector in (2, 226):
            return sixteen(self.mirek)
        if 128 <= selector <= 131:
            # Coolest, physical coolest, warmest, physical warmest.
            return sixteen([self.tc_limits[0], self.tc_limits[2], self.tc_limits[1], self.tc_limits[3]][selector - 128])
        if 233 <= selector <= 238 or 9 <= selector <= 14:
            i = selector - (233 if selector >= 233 else 9)
            return self.channel_levels[i] if i < self.channels else MASK
        if selector in (15, 239):
            return self.rgbwaf_control if self.channels else MASK
        if selector == 208:
            return MASK if self.loaded is None else self.loaded
        if selector == 240:
            return self.side
        return MASK

    def handle(self, n: str, a: int, b: int) -> int | None:
        """Apply one command. Returns the answer byte, or None for no answer."""
        d = self.dtr
        on = self.level > 0
        # QUERY NEXT DEVICE TYPE answers only straight after QUERY DEVICE TYPE said there are several, or
        # after itself.
        chained = self.walk_ok
        self.walk_ok = (n == "general.QueryDeviceType" and len(self.types) > 1) or (
            n == "general.QueryNextDeviceType" and chained
        )
        # Gear without device type 8 ignores the colour command after ENABLE DEVICE TYPE 8.
        if n.startswith("colour.") and 8 not in self.types:
            return None
        if n == "general.DAPC":
            if b != MASK:
                self.set_level(b)
        elif n == "general.Off":
            self.level = 0
            if self.gear_features & 1:
                self.activate()
        elif n == "general.RecallMaxLevel":
            self.set_level(self.max_level)
        elif n == "general.RecallMinLevel":
            self.set_level(self.min_level)
        elif n in ("general.Up", "general.StepUp"):
            if on:
                self.set_level(min(self.max_level, self.level + 1))
        elif n in ("general.Down", "general.StepDown"):
            if on:
                self.set_level(max(self.min_level, self.level - 1))
        elif n == "general.OnAndStepUp":
            self.set_level(self.min_level if not on else min(self.max_level, self.level + 1))
        elif n == "general.StepDownAndOff":
            self.level = 0 if self.level <= self.min_level else self.level - 1
        elif n == "general.GoToLastActiveLevel":
            self.set_level(self.last_active)
        elif n == "general.GoToScene":
            if self.scenes[b & 0x0F] != MASK:
                self.set_level(self.scenes[b & 0x0F])
        elif n == "general.Reset":
            self.reset()
        elif n == "general.StoreActualLevelInDTR0":
            d[0] = self.level
        elif n == "general.SetMaxLevel":
            if self.ignores_max:
                return None
            self.max_level = max(self.min_level, min(254, d[0]))
            if self.level > self.max_level:
                self.level = self.max_level
        elif n == "general.SetMinLevel":
            self.min_level = max(self.physical_minimum, min(self.max_level, d[0]))
            if 0 < self.level < self.min_level:
                self.level = self.min_level
        elif n == "general.SetSystemFailureLevel":
            self.system_failure = d[0]
        elif n == "general.SetPowerOnLevel":
            self.power_on = d[0]
        elif n == "general.SetFadeTime":
            self.fade_time = min(15, d[0])
        elif n == "general.SetFadeRate":
            self.fade_rate = max(1, min(15, d[0]))
        elif n == "general.SetExtendedFadeTime":
            self.extended_fade = d[0] if d[0] <= 0x4F else 0
        elif n == "general.SetScene":
            self.scenes[b & 0x0F] = d[0]
        elif n == "general.RemoveFromScene":
            self.scenes[b & 0x0F] = MASK
        elif n == "general.AddToGroup":
            self.groups |= 1 << (b & 0x0F)
        elif n == "general.RemoveFromGroup":
            self.groups &= ~(1 << (b & 0x0F))
        elif n == "general.SetShortAddress":
            if d[0] == MASK:
                self.short = None
            elif d[0] & 1 and d[0] >> 1 < 64:
                self.short = d[0] >> 1
        # Queries.
        elif n == "general.QueryControlGearPresent":
            return YES
        elif n == "general.QueryStatus":
            return (0x04 if on else 0) | (0x40 if self.short is None else 0)
        elif n == "general.QueryLampPowerOn":
            return YES if on else None
        elif n == "general.QueryMissingShortAddress":
            return YES if self.short is None else None
        elif n == "general.QueryVersionNumber":
            return 0x08
        elif n == "general.QueryDeviceType":
            self.walk = list(self.types)
            return 0xFF if len(self.types) > 1 else self.types[0]
        elif n == "general.QueryNextDeviceType":
            # Each type in turn, then 254.
            return (self.walk.pop(0) if self.walk else 254) if chained else None
        elif n == "general.QueryOperatingMode":
            return 0
        elif n == "general.QueryPhysicalMinimum":
            return self.physical_minimum
        elif n == "general.QueryActualLevel":
            # The quirk answers one step high while the driver is lit, as a miscalibrated driver might.
            return min(254, self.level + 1) if self.level_offset and self.level > 0 else self.level
        elif n == "general.QueryMaxLevel":
            return self.max_level
        elif n == "general.QueryMinLevel":
            return self.min_level
        elif n == "general.QueryPowerOnLevel":
            return self.power_on
        elif n == "general.QuerySystemFailureLevel":
            return self.system_failure
        elif n == "general.QueryFadeTimeFadeRate":
            return (self.fade_time << 4) | self.fade_rate
        elif n == "general.QueryExtendedFadeTime":
            return self.extended_fade
        elif n == "general.QuerySceneLevel":
            return self.scenes[b & 0x0F]
        elif n == "general.QueryGroupsZeroToSeven":
            return self.groups & 0xFF
        elif n == "general.QueryGroupsEightToFifteen":
            return (self.groups >> 8) & 0xFF
        elif n in ("general.QueryContentDTR0", "general.QueryContentDTR1", "general.QueryContentDTR2"):
            return d[int(n[-1])]
        elif n == "general.ReadMemoryLocation":
            if d[1] != 0:
                return None
            # DTR0 moves on even where nothing answers, as a read of the whole bank showed on the bench.
            bank, at = bank0(self.driver, self.output), d[0]
            d[0] = min(255, at + 1)
            return bank[at] if at < len(bank) else None
        # Device type 6.
        elif n == "led.QueryDimmingCurve":
            return 0
        elif n == "led.QueryFastFadeTime":
            return 0
        elif n == "led.QueryMinFastFadeTime":
            return 1
        elif n == "led.QueryExtendedVersionNumber":
            return 1
        elif n in ("led.QueryGearType", "led.QueryFeatures", "led.QueryFailureStatus", "led.QueryOperatingMode"):
            return 0
        # Device type 8: C2 and C5, which both take a colour temperature.
        elif n == "colour.QueryColourTypeFeatures":
            return 0x02 | (self.channels << 5)
        elif n == "colour.QueryColourValue":
            return self.colour_value(d[0])
        elif n == "colour.QueryGearFeaturesStatus":
            return self.gear_features
        elif n == "colour.QueryRBGWAFControl":
            return self.rgbwaf_control if self.channels else None
        elif n == "colour.QueryAssignedColour":
            # 0 is a channel with no colour assigned, 255 a channel the gear does not have.
            return 0 if d[0] < self.channels else MASK
        elif n == "colour.QueryColourStatus":
            # With a temporary colour loaded it names that side, before the ACTIVATE, as the DA5-L does.
            return self.side if self.loaded is None else self.loaded
        elif n == "colour.QueryExtendedVersionNumber":
            return 2
        elif n == "colour.SetTemporaryColourTemperature":
            self.temp_tc = (d[1] << 8) | d[0]
            self.loaded = TC
        elif n == "colour.SetTemporaryRGBDimLevel":
            if self.channels:
                self.temp_channels = list(d)
                self.loaded = RGB
        # SET TEMPORARY WAF DIMLEVEL is not here: it did nothing on tape B's driver.
        elif n == "colour.SetTemporaryRGBWAFControl":
            if self.channels:
                self.temp_control = d[0]
        elif n == "colour.Activate":
            self.activate()
        elif n == "colour.StoreColourTemperatureTcLimit":
            if d[2] <= 3:
                self.tc_limits[d[2]] = (d[1] << 8) | d[0]
        elif n == "colour.StoreGearFeaturesStatus":
            self.gear_features = d[0] & 1
        elif n == "colour.ColourTemperatureTcStepCooler":
            if self.side == TC:
                self.mirek = max(self.tc_limits[0], self.mirek - 1)
        elif n == "colour.ColourTemperatureTcStepWarmer":
            if self.side == TC:
                self.mirek = min(self.tc_limits[1], self.mirek + 1)
        elif n == "colour.CopyReportToTemporary":
            self.temp_tc = self.mirek
            self.temp_channels = list(self.channel_levels)
            self.loaded = self.side
        return None

    def special(self, n: str, b: int) -> int | None:
        """Special commands: every gear hears them, whatever its address."""
        if n == "general.Terminate":
            self.initialised = False
            self.withdrawn = False
        elif n == "general.DTR0":
            self.dtr[0] = b
        elif n == "general.DTR1":
            self.dtr[1] = b
        elif n == "general.DTR2":
            self.dtr[2] = b
        elif n == "general.Initialise":
            if b == 0 or (b == 0xFF and self.short is None) or (self.short is not None and b == (self.short << 1) | 1):
                self.initialised = True
                self.withdrawn = False
        elif not self.initialised:
            return None
        elif n == "general.Randomise":
            self.random_address = self.rng.randrange(0, 0x1000000)
        elif n == "general.SearchaddrH":
            self.search[0] = b
        elif n == "general.SearchaddrM":
            self.search[1] = b
        elif n == "general.SearchaddrL":
            self.search[2] = b
        elif n == "general.Compare":
            return YES if not self.withdrawn and self.random_address <= self.search_address() else None
        elif n == "general.Withdraw":
            if self.random_address == self.search_address():
                self.withdrawn = True
        elif n == "general.ProgramShortAddress":
            if self.random_address == self.search_address():
                self.short = None if b == MASK else b >> 1
        elif n == "general.VerifyShortAddress":
            return YES if self.short is not None and b == (self.short << 1) | 1 else None
        elif n == "general.QueryShortAddress":
            if self.random_address == self.search_address():
                return MASK if self.short is None else (self.short << 1) | 1
        return None


def tape_b(light_type: str, short: int | None, level_offset: bool = False, ignores_max: bool = False) -> list[Gear]:
    """Tape B's driver: one gear in C5, five at addresses in a row in 5C."""
    return [
        Gear(
            short=None if short is None else short + i,
            light_type=light_type,
            driver=TAPE_B,
            output=i,
            level_offset=level_offset,
            ignores_max=ignores_max,
            mirek=304,
        )
        for i in range(OUTPUTS_5C if light_type == "5C" else 1)
    ]


def bench(quirk: str | None = None, unaddressed: bool = False, light_type: str = "C5") -> list[Gear]:
    offset = quirk == "level-offset"
    gear = [
        Gear(short=0, light_type="C2", driver=TAPE_A, level_offset=offset),
        *tape_b(light_type, 1, offset, quirk == "max-level"),
    ]
    if unaddressed:
        gear.append(Gear(short=None, light_type="C2", driver=EXTRA))
    return gear


class FakeBus:
    """Every gear hears every frame. Two answers at once are a framing error."""

    def __init__(self, gear: list[Gear], echo: Callable[[str], None] | None = None):
        self.gear = gear
        self.echo = echo
        self.previous: Command | None = None
        self.log: list[tuple[int, int, str]] = []

    def buttons(self, line: str) -> str | None:
        """What the two buttons on tape B's driver do, typed as a line. Returns what to say about it.

        `light-type C5` or `light-type 5C` changes the light type. `address N` sets the address, the first
        of five in a row in 5C. None for any other line.
        """
        word, *rest = line.split() or [""]
        value = rest[0].upper() if len(rest) == 1 else ""
        mine = [g for g in self.gear if g.driver == TAPE_B]
        if word == "light-type":
            if value not in LIGHT_TYPES:
                return f"light-type takes {' or '.join(LIGHT_TYPES)}"
            if value == mine[0].light_type:
                return f"tape B's driver is in {value} already"
            self._change_light_type(value, mine[0])
            return f"tape B's driver is in {value}, reset: no address, lit at 254. Set its address with address N"
        if word == "address":
            last = 64 - len(mine)
            if not (value.isascii() and value.isdigit() and int(value) <= last):
                return f"address takes 0 to {last} in {mine[0].light_type}"
            for g in mine:
                g.short = int(value) + g.output
            return f"tape B's driver is at address {', '.join(str(g.short) for g in mine)}"
        return None

    def _change_light_type(self, light_type: str, old: Gear) -> None:
        """A change of light type resets the driver, as measured. C5 comes up on red, green and blue."""
        fresh = tape_b(light_type, None, old.level_offset, old.ignores_max)
        for g in fresh:
            g.level = 254
            g.side = RGB
            g.channel_levels = [254] * 3
        # One assignment, because frames are delivered on another thread.
        self.gear = sorted([g for g in self.gear if g.driver != TAPE_B] + fresh, key=lambda g: g.driver)

    def deliver(self, a: int, b: int) -> tuple[int, int | None]:
        """One forward frame. Returns (number of answers, the answer if exactly one)."""
        cmd = frames.decode(a, b, self.previous)
        self.previous = cmd
        n = frames.name(cmd) if cmd is not None else "unknown"
        self.log.append((a, b, n))
        if self.echo is not None:
            self.echo(f"bus {a:02x}{b:02x} {n}")
        if cmd is None:
            return 0, None
        answers: list[int] = []
        for g in self.gear:
            special = 0xA0 <= a <= 0xCB and a & 1
            if special or not g.hears(a):
                # Any frame on the bus breaks the QUERY NEXT DEVICE TYPE chain, heard or not.
                g.walk_ok = False
            r = g.special(n, b) if special else (g.handle(n, a, b) if g.hears(a) else None)
            if r is not None:
                answers.append(r)
        return len(answers), answers[0] if len(answers) == 1 else None


class FakeHasseb:
    """A hasseb on a fake bus. Thread-safe enough for the server's one HID thread and a test thread."""

    def __init__(self, bus: FakeBus, quirk: str | None = None, firmware: tuple[int, int] = (2, 4)):
        self.bus = bus
        self.quirk = quirk
        self.firmware = firmware
        self.plugged = True
        self.reports: deque[bytes] = deque()
        self.lock = threading.Lock()
        self.reads = 0
        self.wrong_sent = False

    def write(self, report: bytes) -> None:
        if not self.plugged:
            raise OSError("the fake hasseb is unplugged")
        if len(report) != 10 or report[0] != PREAMBLE:
            return
        kind, seq = report[1], report[2]
        if kind == CMD_VERSION:
            if self.quirk == "no-answer":
                return
            # As the real unit answers: the sequence number of a version report is 0.
            self._push(bytes([PREAMBLE, CMD_VERSION, 0, self.firmware[0], self.firmware[1], 0, 0, 0, 0, 0]))
            return
        if kind != CMD_SEND:
            return
        a, b = report[7], report[8]
        report_twice = bool(report[6])
        count, answer = self.bus.deliver(a, b)
        if report[6]:
            count, answer = self.bus.deliver(a, b)
        if self.quirk == "no-answer":
            return
        late = self.quirk == "slow"
        if self.quirk == "wrong-sequence" and not self.wrong_sent:
            # One stray report for another sequence number, which the server must drop.
            self.wrong_sent = True
            self._push(bytes([PREAMBLE, CMD_SEND, (seq + 7) % 255 + 1, 2, 1, 0x55, 0, 0, 0, 0]))
        if not report[4]:
            return  # As the real unit: no report for a frame that did not ask for one.
        if count == 0:
            status, length, data = 1, 1, 0
        elif count == 1 and answer is not None:
            status, length, data = 2, 1, answer
        else:
            status, length, data = 3, 0, 0
        report = bytes([PREAMBLE, CMD_SEND, seq, status, length, data, 0, 0, 0, 0])
        if late:
            # The answer comes after the server's timeout, so the server must drop it.
            threading.Timer(TIMEOUT_TWICE_S + 0.05, self._push, (report,)).start()
        elif report_twice:
            # As the real unit: the report that ends a send-twice frame comes after its second copy.
            threading.Timer(TWICE_DONE_S + 0.02, self._push, (report,)).start()
        else:
            self._push(report)

    def _push(self, report: bytes) -> None:
        with self.lock:
            self.reports.append(report)

    def read(self, timeout_ms: int) -> bytes | None:
        if not self.plugged:
            raise OSError("the fake hasseb is unplugged")
        self.reads += 1
        # Every other read is an idle report, as the old firmware sent them continuously.
        if self.reads % 2 == 0:
            return bytes([PREAMBLE, 0, 0, 0, 0, 0, 0, 0, 0, 0])
        with self.lock:
            if self.reports:
                return self.reports.popleft()
        time.sleep(min(timeout_ms, 5) / 1000)
        return None

    def close(self) -> None:
        pass
