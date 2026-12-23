"""Read both drivers as they are, before the app writes its safety profile to them.

Hardware day, part 2 (docs/TEST_PLAN.md section 10). Choosing Hardware or Both in the app scans the bus
and then writes MAX LEVEL, POWER ON LEVEL and SYSTEM FAILURE LEVEL to each driver, so the values the
drivers shipped with have to be read first, outside the app. This script does that.

It sends queries only, with the two kinds of frame a query can need before it: a load of DTR0 or DTR1,
which the driver does not keep, and ENABLE DEVICE TYPE. It sends no level, no OFF, no scene and no
command that stores a setting. It goes round the app and its governor, which is why it is kept to
frames that cannot change the light or a stored value.

Run it from the repository root with the server stopped, so one program has the hasseb:

    server/.venv/bin/python -m tools.read_as_shipped

It prints one line per answer and, with --json FILE, writes the answers to a file.
"""

from __future__ import annotations

import argparse
import json
import sys
import time

from dali.address import GearBroadcast, GearShort
from dali.command import Command
from dali.gear import colour as c
from dali.gear import general as g
from dali.gear import led

from server import hasseb as hb
from server import protocol as p

STATUS = {p.REPLY: "reply", p.NO_REPLY: "none", p.FRAMING_ERROR: "framing", p.HASSEB_TIMEOUT: "timeout"}

# What a script that only reads may send. Anything else is a fault in this file, and it stops.
ALLOWED_NON_QUERIES = (g.DTR0, g.DTR1, g.EnableDeviceType)
# Memory bank 0, locations 11 to 18: the identification number, which is the unit's serial number.
SERIAL_LOCATIONS = range(11, 19)
HIDDEN = "hidden"


def allowed(cmd: Command) -> bool:
    """True for what this script may send: a QUERY, READ MEMORY LOCATION, a DTR load, ENABLE DEVICE TYPE.

    python-dali's `is_query` is not enough. It is also true for WRITE MEMORY LOCATION and COMPARE.
    """
    if cmd.sendtwice:
        return False
    if isinstance(cmd, ALLOWED_NON_QUERIES):
        return True
    name = type(cmd).__name__
    return bool(cmd.is_query) and (name.startswith("Query") or name == "ReadMemoryLocation")

# QUERY COLOUR VALUE selectors (docs/research/dali.md, DT8 queries).
COLOUR_SELECTORS = {
    "x": 0,
    "y": 1,
    "tc": 2,
    "red": 9,
    "green": 10,
    "blue": 11,
    "white": 12,
    "amber": 13,
    "free": 14,
    "rgbwaf_control": 15,
    "tc_coolest": 128,
    "tc_physical_coolest": 129,
    "tc_warmest": 130,
    "tc_physical_warmest": 131,
    "report_x": 224,
    "report_y": 225,
    "report_tc": 226,
    "report_red": 233,
    "report_green": 234,
    "report_blue": 235,
    "report_white": 236,
    "report_amber": 237,
    "report_free": 238,
    "report_rgbwaf_control": 239,
    "report_colour_type": 240,
}


class Reader:
    def __init__(self, bus: hb.Hasseb):
        self.bus = bus
        self.frames = 0
        self.started = time.monotonic()

    def send(self, cmd: Command) -> int | str:
        """Send one command. Returns the answer byte, or the name of what came in its place."""
        if not allowed(cmd):
            raise SystemExit(f"refusing to send {cmd!r}: this script only reads")
        a, b = cmd.frame.as_byte_sequence
        status, data = self.bus.transmit(a, b, bool(cmd.is_query), False)
        self.frames += 1
        if status == p.REPLY:
            return data
        return STATUS.get(status, f"status {status}")

    def dt(self, device_type: int, cmd: Command) -> int | str:
        self.send(g.EnableDeviceType(device_type))
        return self.send(cmd)

    def colour_value(self, addr: GearShort, selector: int) -> dict[str, int | str]:
        """A 16-bit colour value: the high byte is the answer, the low byte is left in DTR0."""
        self.send(g.DTR0(selector))
        high = self.dt(8, c.QueryColourValue(addr))
        low = self.send(g.QueryContentDTR0(addr))
        out: dict[str, int | str] = {"high": high, "low": low}
        if isinstance(high, int) and isinstance(low, int):
            out["value"] = high * 256 + low
        return out


def read_driver(r: Reader, n: int, identifiers: bool = False) -> dict[str, object]:
    a = GearShort(n)
    out: dict[str, object] = {}

    def put(key: str, value: object) -> None:
        out[key] = value
        print(f"  A{n} {key}: {value}")

    put("status", r.send(g.QueryStatus(a)))
    put("device_type", r.send(g.QueryDeviceType(a)))
    if out["device_type"] == 255:
        types = []
        for _ in range(8):
            nxt = r.send(g.QueryNextDeviceType(a))
            if not isinstance(nxt, int) or nxt == 254:
                break
            types.append(nxt)
        put("device_types", types)
    put("version_number", r.send(g.QueryVersionNumber(a)))
    put("actual_level", r.send(g.QueryActualLevel(a)))
    put("physical_minimum", r.send(g.QueryPhysicalMinimum(a)))
    put("min_level", r.send(g.QueryMinLevel(a)))
    put("max_level", r.send(g.QueryMaxLevel(a)))
    put("power_on_level", r.send(g.QueryPowerOnLevel(a)))
    put("system_failure_level", r.send(g.QuerySystemFailureLevel(a)))
    put("fade_time_fade_rate", r.send(g.QueryFadeTimeFadeRate(a)))
    put("extended_fade_time", r.send(g.QueryExtendedFadeTime(a)))
    put("operating_mode", r.send(g.QueryOperatingMode(a)))
    put("light_source_type", r.send(g.QueryLightSourceType(a)))
    put("groups_0_7", r.send(g.QueryGroupsZeroToSeven(a)))
    put("groups_8_15", r.send(g.QueryGroupsEightToFifteen(a)))
    put("scenes", [r.send(g.QuerySceneLevel(a, s)) for s in range(16)])
    random = [
        r.send(q(a)) for q in (g.QueryRandomAddressH, g.QueryRandomAddressM, g.QueryRandomAddressL)
    ]
    # The random address and the serial number name one unit. They are read, and kept out of the
    # output unless asked for, so a saved file can be shared.
    put("random_address", random if identifiers else HIDDEN)

    # Part 207, LED gear.
    put("dt6_gear_type", r.dt(6, led.QueryGearType(a)))
    put("dt6_dimming_curve", r.dt(6, led.QueryDimmingCurve(a)))
    put("dt6_possible_operating_modes", r.dt(6, led.QueryPossibleOperatingModes(a)))
    put("dt6_features", r.dt(6, led.QueryFeatures(a)))
    put("dt6_failure_status", r.dt(6, led.QueryFailureStatus(a)))
    put("dt6_fast_fade_time", r.dt(6, led.QueryFastFadeTime(a)))
    put("dt6_min_fast_fade_time", r.dt(6, led.QueryMinFastFadeTime(a)))
    put("dt6_extended_version", r.dt(6, led.QueryExtendedVersionNumber(a)))

    # Part 209, colour control.
    put("dt8_gear_features_status", r.dt(8, c.QueryGearFeaturesStatus(a)))
    put("dt8_colour_status", r.dt(8, c.QueryColourStatus(a)))
    put("dt8_colour_type_features", r.dt(8, c.QueryColourTypeFeatures(a)))
    put("dt8_rgbwaf_control", r.dt(8, c.QueryRBGWAFControl(a)))
    put("dt8_extended_version", r.dt(8, c.QueryExtendedVersionNumber(a)))
    assigned = []
    for channel in range(6):
        r.send(g.DTR0(channel))
        assigned.append(r.dt(8, c.QueryAssignedColour(a)))
    put("dt8_assigned_colours", assigned)

    # The standard's note: QUERY ACTUAL LEVEL refreshes the report values before they are read.
    r.send(g.QueryActualLevel(a))
    for name, selector in COLOUR_SELECTORS.items():
        put(f"colour_{name}", r.colour_value(a, selector))

    # Memory bank 0, locations 0 to 26. Each read moves DTR0 on by one.
    r.send(g.DTR1(0))
    r.send(g.DTR0(0))
    bank = [r.send(g.ReadMemoryLocation(a)) for _ in range(27)]
    if not identifiers:
        bank = [HIDDEN if i in SERIAL_LOCATIONS else v for i, v in enumerate(bank)]
    put("memory_bank_0", bank)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--json", help="also write the answers to this file")
    ap.add_argument(
        "--identifiers",
        action="store_true",
        help="include each unit's serial number and random address. Keep such output out of the repo",
    )
    ap.add_argument("--trace", action="store_true", help="print every hasseb report but idle ones")
    args = ap.parse_args()

    device = hb.open_real()
    if device is None:
        print("No hasseb found. Check its USB cable, and that the server is not running.")
        return 1
    bus = hb.Hasseb(device, print if args.trace else None)
    try:
        version = bus.firmware_version()
        if version is None:
            print("The hasseb did not answer the firmware version request.")
            return 1
        print(f"hasseb firmware {version[0]}.{version[1]}")
        r = Reader(bus)
        result: dict[str, object] = {"firmware": list(version), "drivers": {}}

        present = []
        for n in range(64):
            answer = r.send(g.QueryControlGearPresent(GearShort(n)))
            if answer != "none":
                present.append(n)
                print(f"address {n}: {answer}")
        result["present"] = present
        missing = r.send(g.QueryMissingShortAddress(GearBroadcast()))
        result["missing_short_address"] = missing
        print(f"present: {present}. QUERY MISSING SHORT ADDRESS: {missing}")

        for n in present:
            print(f"driver at address {n}")
            result["drivers"][str(n)] = read_driver(r, n, args.identifiers)  # type: ignore[index]

        elapsed = time.monotonic() - r.started
        result["frames"] = r.frames
        result["seconds"] = round(elapsed, 2)
        result["idle_reports"] = bus.idle
        print(f"{r.frames} frames in {elapsed:.1f} s, {bus.idle} idle reports seen")
        if args.json:
            with open(args.json, "w", encoding="utf-8") as f:
                json.dump(result, f, indent=2)
            print(f"written to {args.json}")
    finally:
        device.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
