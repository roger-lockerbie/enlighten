"""Measure how the two bench drivers fade, one slow change at a time.

Hardware day, the fade items of parts 5 and 8 (docs/TEST_PLAN.md section 10). On hardware the app
refuses a fade on these drivers until their fade behaviour has been measured, so the fades that
measure it cannot go through the app. This script sends them.

WARNING: this script talks to the hasseb directly. It goes round the app, so nothing here has the
safety governor, the rate guard, the brightness ceiling or Panic. Ctrl-C is its stop: it switches both
tapes off and sets the fade times back. Its own limits, which `Sender` enforces on every frame:

  - It sends only what is on its list: queries, DTR loads, ENABLE DEVICE TYPE, a level, OFF, the three
    fade settings, a temporary colour temperature, temporary RGB levels and ACTIVATE.
  - A level, a setting or a colour goes only to the two bench addresses, 0 and 1. OFF may go to every
    driver, and a query, which changes nothing, to any address.
  - No level above arc 170, which is 10% output.
  - At least 2 seconds between any two changes of light. The OFF that ends a step or the run is
    never held, and a level after an OFF waits like any other.

Each step is one slow change, or two a few seconds apart, at a low level. Nothing here flashes. All the
same, do not run it near anyone who is sensitive to flashing light without telling them first.

Run it from the repository root with the server stopped, so one program has the hasseb:

    server/.venv/bin/python -m tools.fade_bench --json <a file outside the repository>

Each step says what it will do and what to watch, waits for Enter, runs, prints what the driver
answered while it ran, and asks what you saw. `--list` names the steps and `--step NAME` runs one.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field

from dali.address import GearBroadcast, GearShort
from dali.command import Command
from dali.gear import colour as c
from dali.gear import general as g

from server import hasseb as hb
from server import protocol as p
from tools import read_as_shipped as ras

ADDRESSES = (0, 1)
MAX_ARC = 170  # 10% output on the standard curve.
MIN_CHANGE_GAP_S = 2.0
LOW, HIGH = 120, MAX_ARC  # About 2.6% and 10%.
FADE_4S, FADE_16S = 6, 10  # Fade time settings: 4.0 s and 16.0 s in the DALI table.
WARM, NEUTRAL, COOL = 400, 250, 160  # Mirek. The drivers' limits are 400 and 160.
RED, BLUE = (254, 0, 0), (0, 0, 254)

SETTINGS = (g.SetFadeTime, g.SetFadeRate, g.SetExtendedFadeTime)
COLOUR_LOADS = (c.SetTemporaryColourTemperature, c.SetTemporaryRGBDimLevel)
CHANGES_LIGHT = (g.DAPC, g.Off, c.Activate)


def _short(cmd: Command) -> int | None:
    dest = getattr(cmd, "destination", None)
    return dest.address if isinstance(dest, GearShort) else None


def allowed(cmd: Command) -> bool:
    """True for what this script may send. The exact class is checked, so a subclass is not let in."""
    kind = type(cmd)
    if kind is g.DTR2 or ras.allowed(cmd):
        return True
    if kind is g.Off:
        return _short(cmd) in ADDRESSES or isinstance(cmd.destination, GearBroadcast)
    if _short(cmd) not in ADDRESSES:
        return False
    if kind is g.DAPC:
        return isinstance(cmd.power, int) and 0 <= cmd.power <= MAX_ARC
    return kind in SETTINGS or kind in COLOUR_LOADS or kind is c.Activate


class Stopped(Exception):
    """The hasseb did not report a frame, or a setting did not read back. The run ends safely."""


class Sender:
    """Every frame goes through here: the list above, and the pause between changes of light."""

    def __init__(
        self,
        bus,
        now: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self.bus = bus
        self.now = now
        self.sleep = sleep
        self.frames = 0
        self.last_change: float | None = None
        self.busy = False  # A frame is with the hasseb.
        self.stop_asked = False
        self.closing = False  # make_safe is running: nothing interrupts it.

    def interrupt(self) -> None:
        """Ctrl-C, or the terminal closing. A frame in flight finishes first: one written while a
        send-twice pair is on the wire is what locked the hasseb up (docs/research/hasseb.md)."""
        if self.closing:
            return
        if self.busy:
            self.stop_asked = True
            return
        raise KeyboardInterrupt

    def hold(self) -> None:
        """Wait until a change of light may go out."""
        if self.last_change is not None:
            wait = self.last_change + MIN_CHANGE_GAP_S - self.now()
            if wait > 0:
                self.sleep(wait)

    def send(self, cmd: Command) -> int | str:
        """Send one command. Returns the answer byte, or the name of what came in its place."""
        if not allowed(cmd):
            raise SystemExit(f"refusing to send {cmd!r}: it is not on this script's list")
        kind = type(cmd)
        if kind in CHANGES_LIGHT:
            if kind is not g.Off:
                self.hold()
            self.last_change = self.now()
        a, b = cmd.frame.as_byte_sequence
        self.busy = True
        try:
            status, data = self.bus.transmit(a, b, bool(cmd.is_query), bool(cmd.sendtwice))
        finally:
            self.busy = False
        self.frames += 1
        if self.stop_asked and not self.closing:
            self.stop_asked = False
            raise KeyboardInterrupt
        if kind in CHANGES_LIGHT:
            self.last_change = self.now()
        if status == p.REPLY:
            return data
        if status == p.HASSEB_TIMEOUT:
            raise Stopped(f"the hasseb did not report {kind.__name__}")
        return ras.STATUS.get(status, f"status {status}")

    def dt8(self, cmd: Command) -> int | str:
        self.send(g.EnableDeviceType(8))
        return self.send(cmd)


SIXTEEN_BIT = (2, 194, 226)  # QUERY COLOUR VALUE selectors that answer in two bytes: the Tc ones.


@dataclass
class Bench:
    """What the steps use. Everything that reaches the bus goes through `tx`."""

    tx: Sender
    say: Callable[[str], None] = print
    samples: list[dict[str, object]] = field(default_factory=list)
    t0: float = 0.0
    silent: int = 0  # Queries in a row that the hasseb did not report.

    # Settings

    def set_fade(self, n: int, setting: int) -> None:
        """Set the fade time and read it back, twice if need be. A fade that did not store ends the run."""
        a = GearShort(n)
        back: int | str = "not sent"
        for _ in range(2):
            self.tx.send(g.DTR0(setting))
            self.tx.send(g.SetFadeTime(a))
            back = self.ask(g.QueryFadeTimeFadeRate(a))
            if isinstance(back, int) and back >> 4 == setting:
                return
        raise Stopped(f"address {n}: fade time {setting} read back as {back}")

    # Colour and level

    def load_tc(self, n: int, mirek: int) -> None:
        self.tx.send(g.DTR0(mirek & 0xFF))
        self.tx.send(g.DTR1(mirek >> 8))
        self.tx.dt8(c.SetTemporaryColourTemperature(GearShort(n)))

    def load_rgb(self, n: int, rgb: tuple[int, int, int]) -> None:
        self.tx.send(g.DTR0(rgb[0]))
        self.tx.send(g.DTR1(rgb[1]))
        self.tx.send(g.DTR2(rgb[2]))
        self.tx.dt8(c.SetTemporaryRGBDimLevel(GearShort(n)))

    def load(self, n: int, colour: int | tuple[int, int, int]) -> None:
        if isinstance(colour, int):
            self.load_tc(n, colour)
        else:
            self.load_rgb(n, colour)

    def activate(self, n: int) -> None:
        self.tx.hold()  # Before the ENABLE DEVICE TYPE, so nothing delays the ACTIVATE after it.
        self.tx.dt8(c.Activate(GearShort(n)))
        self._note("sent", "activate")

    def level(self, n: int, arc: int) -> None:
        self.tx.send(g.DAPC(GearShort(n), arc))
        self._note("sent", f"level {arc}")

    def off(self, n: int) -> None:
        """An OFF that is part of a step waits like any change: on then off at once is a blip."""
        self.tx.hold()
        self.tx.send(g.Off(GearShort(n)))
        self._note("sent", "off")

    def colour(self, n: int, colour: int | tuple[int, int, int]) -> None:
        """A colour on a tape that is off, with no fade. The ACTIVATE shows nothing: the tape is dark."""
        self.set_fade(n, 0)
        self.load(n, colour)
        self.activate(n)

    def light(self, n: int, colour: int | tuple[int, int, int], arc: int) -> None:
        """The starting state of a step: this colour at this level, with no fade."""
        self.colour(n, colour)
        self.level(n, arc)
        self.say("   Set up: this is the starting light.")

    # Reading while the light moves

    def ask(self, cmd: Command, dt8: bool = False) -> int | str:
        """A query. One the hasseb does not report is noted and passed over. Two in a row end the run."""
        try:
            answer = self.tx.dt8(cmd) if dt8 else self.tx.send(cmd)
        except Stopped:
            self.silent += 1
            if self.silent >= 2:
                raise
            return "timeout"
        self.silent = 0
        return answer

    def colour_value(self, n: int, selector: int) -> object:
        a = GearShort(n)
        self.tx.send(g.DTR0(selector))
        high = self.ask(c.QueryColourValue(a), dt8=True)
        if selector not in SIXTEEN_BIT:
            return high  # A channel level, 0 to 254, or 255 for none.
        low = self.ask(g.QueryContentDTR0(a))
        if isinstance(high, int) and isinstance(low, int):
            return high * 256 + low
        return [high, low]

    def start(self, n: int, colour: tuple[int, ...] = ()) -> None:
        """Read the state before the change, then time zero. The change goes out with no pause."""
        self.tx.hold()
        a = GearShort(n)
        before: dict[str, object] = {
            "level": self.ask(g.QueryActualLevel(a)),
            "status": self.ask(g.QueryStatus(a)),
            "colour_status": self.ask(c.QueryColourStatus(a), dt8=True),
        }
        for s in colour:
            before[f"colour_{s}"] = self.colour_value(n, s)
        self.samples = [{"t": None, "what": "before", "value": before}]
        self.t0 = self.tx.now()
        self.say("   >>> NOW: the change being measured.")

    def _note(self, what: str, value: object) -> None:
        self.samples.append({"t": round(self.tx.now() - self.t0, 3), "what": what, "value": value})

    def watch(self, n: int, seconds: float, colour: tuple[int, ...] = (), side: bool = False) -> None:
        """Ask for the level and the status in turn for this long, with any colour values wanted."""
        a = GearShort(n)
        end = self.tx.now() + seconds
        selectors = list(colour)
        while self.tx.now() < end:
            self._note("level", self.ask(g.QueryActualLevel(a)))
            self._note("status", self.ask(g.QueryStatus(a)))
            if side:
                self._note("colour_status", self.ask(c.QueryColourStatus(a), dt8=True))
            if selectors:
                s = selectors.pop(0)
                selectors.append(s)
                self._note(f"colour_{s}", self.colour_value(n, s))

    def after(self, n: int, colour: tuple[int, ...]) -> None:
        """The colour values once the change is over."""
        self._note("after", {f"colour_{s}": self.colour_value(n, s) for s in colour})


def summary(samples: list[dict[str, object]]) -> dict[str, object]:
    """What the answers say: the level before, when it first moved and when it settled, when the
    fade-running bit was set, when the lamp went off, and the first and last of each colour value."""
    timed = [s for s in samples if s["t"] is not None]
    before = next((s["value"] for s in samples if s["what"] == "before"), {})
    levels = [(s["t"], s["value"]) for s in timed if s["what"] == "level" and isinstance(s["value"], int) and s["value"] != 255]
    status = [(s["t"], s["value"]) for s in timed if s["what"] == "status" and isinstance(s["value"], int)]
    running = [t for t, v in status if v & 0x10]
    out: dict[str, object] = {"before": before, "level_readings": len(levels)}
    if levels:
        first = before.get("level") if isinstance(before.get("level"), int) else levels[0][1]
        last = levels[-1][1]
        moved = [t for t, v in levels if v != first]
        settled_at = levels[-1][0]
        for t, v in reversed(levels):  # The start of the run of readings that ends at the last level.
            if v != last:
                break
            settled_at = t
        out["level_last"] = last
        out["level_first_moved_s"] = moved[0] if moved else None
        out["level_settled_s"] = settled_at if moved else None
        out["distinct_levels"] = len({v for _, v in levels} | {first})
    out["fade_bit_first_s"] = running[0] if running else None
    out["fade_bit_last_s"] = running[-1] if running else None
    lamp_off = [t for t, v in status if not v & 0x04]
    if lamp_off and isinstance(before.get("status"), int) and before["status"] & 0x04:
        out["lamp_off_s"] = lamp_off[0]
    for key in sorted({s["what"] for s in timed if str(s["what"]).startswith("colour_")}):
        values = [s["value"] for s in timed if s["what"] == key]
        out[key] = {"first": values[0], "last": values[-1], "distinct": len({json.dumps(v) for v in values})}
    for s in timed:
        if s["what"] == "after":
            out["after"] = s["value"]
        if str(s["what"]).endswith("_missed_of_20"):
            out[str(s["what"])] = len(s["value"])  # type: ignore[arg-type]
    return out


# The steps. Each is one slow change, or two a few seconds apart. `tape` is the address it lights.


@dataclass(frozen=True)
class Step:
    name: str
    tape: int
    does: str
    look_for: str
    run: Callable[[Bench], None]


def _level_up(b: Bench) -> None:
    b.light(0, NEUTRAL, LOW)
    b.set_fade(0, FADE_4S)
    b.start(0)
    b.level(0, HIGH)
    b.watch(0, 6)


def _from_off(b: Bench) -> None:
    b.colour(0, NEUTRAL)  # The tape stays dark: the first light is the fade itself.
    b.set_fade(0, FADE_4S)
    b.start(0)
    b.level(0, HIGH)
    b.watch(0, 6)


def _to_off(b: Bench) -> None:
    b.light(0, NEUTRAL, HIGH)
    b.set_fade(0, FADE_4S)
    b.start(0)
    b.level(0, 0)
    b.watch(0, 6)


def _new_level_mid_fade(b: Bench) -> None:
    b.light(0, NEUTRAL, LOW)
    b.set_fade(0, FADE_4S)
    b.start(0)
    b.level(0, HIGH)
    b.watch(0, 2)
    b.level(0, LOW)
    b.watch(0, 6)


def _off_mid_fade(b: Bench) -> None:
    b.light(0, NEUTRAL, LOW)
    b.set_fade(0, FADE_4S)
    b.start(0)
    b.level(0, HIGH)
    b.watch(0, 2)
    b.off(0)
    b.watch(0, 2)


# Tc in use (2) and the Tc the driver reports (226): which of the two follows the light is not known.
TC = (2, 226)


def _tc_step(b: Bench) -> None:
    b.light(0, WARM, HIGH)
    b.load_tc(0, COOL)
    b.start(0, TC)
    b.activate(0)
    b.watch(0, 3, colour=TC)


def _tc_fade(setting: int, watch_s: float) -> Callable[[Bench], None]:
    def run(b: Bench) -> None:
        b.light(0, WARM, HIGH)
        b.set_fade(0, setting)
        b.load_tc(0, COOL)
        b.start(0, TC)
        b.activate(0)
        b.watch(0, watch_s, colour=TC)

    return run


def _rgb_fade(b: Bench) -> None:
    b.light(1, RED, HIGH)
    b.set_fade(1, FADE_16S)
    b.load_rgb(1, BLUE)
    b.start(1, (9, 11))
    b.activate(1)
    b.watch(1, 19, colour=(9, 11))


BOTH_SIDES = (2, 9, 11)  # Tc, red and blue.


def _side(first: int | tuple[int, int, int], then: int | tuple[int, int, int]) -> Callable[[Bench], None]:
    def run(b: Bench) -> None:
        b.light(1, first, HIGH)
        b.set_fade(1, FADE_4S)
        b.load(1, then)
        b.start(1, BOTH_SIDES)
        b.activate(1)
        b.watch(1, 6, side=True)
        b.after(1, BOTH_SIDES)

    return run


def _settings_read_back(b: Bench) -> None:
    """Write each fade setting 20 times and count the writes that did not read back. No light."""
    a = GearShort(0)
    b.start(0)
    kinds = (
        ("fade_time", g.SetFadeTime, lambda i: i % 16, g.QueryFadeTimeFadeRate, 4),
        ("fade_rate", g.SetFadeRate, lambda i: 1 + i % 15, g.QueryFadeTimeFadeRate, 0),
        ("extended_fade", g.SetExtendedFadeTime, lambda i: (19 - i) * 4, g.QueryExtendedFadeTime, None),
    )
    for name, write, value, query, shift in kinds:
        b.say(f"   Writing {name.replace('_', ' ')} 20 times. About 15 seconds.")
        missed = []
        for i in range(20):
            v = value(i)
            b.tx.send(g.DTR0(v))
            b.tx.send(write(a))
            back = b.ask(query(a))
            if isinstance(back, int) and shift is not None:
                back = (back >> shift) & 0x0F
            if back != v:
                missed.append({"wrote": v, "read": back})
        b._note(f"{name}_missed_of_20", missed)


STEPS = (
    Step("level-up", 0, "Tape A fades from dim to 10% over 4 seconds.",
         "A smooth rise over about 4 seconds, or a step.", _level_up),
    Step("from-off", 0, "Tape A, dark, is asked for 10% with a 4 second fade.",
         "Does it rise smoothly from dark, or jump on at some level and fade from there?", _from_off),
    Step("to-off", 0, "Tape A at 10% is asked for level 0 with a 4 second fade.",
         "Does it fade down over 4 seconds and then go dark, or go dark at once?", _to_off),
    Step("new-level-mid-fade", 0, "Tape A starts a 4 second fade up, and 2 seconds in is asked to fade back down.",
         "Does it turn round smoothly from where it was, or jump first?", _new_level_mid_fade),
    Step("off-mid-fade", 0, "Tape A starts a 4 second fade up, and 2 seconds in is switched off.",
         "Does it go dark at once?", _off_mid_fade),
    Step("tc-step", 0, "Tape A at 10% changes from its warmest white to its coolest with no fade.",
         "One moment, or a short ramp you can see?", _tc_step),
    Step("tc-fade", 0, "Tape A at 10% changes from warmest to coolest with a 4 second fade.",
         "Does the colour cross-fade over about 4 seconds, or jump? Does the brightness dip or swell on the way?",
         _tc_fade(FADE_4S, 6)),
    Step("tc-fade-long", 0, "The same change with a 16 second fade, so the colour can be read part way.",
         "A slow, even cross-fade over about 16 seconds?", _tc_fade(FADE_16S, 19)),
    Step("rgb-fade", 1, "Tape B at 10% changes from red to blue with a 16 second fade.",
         "Does red fade down as blue fades up, through purple, over about 16 seconds? Or does it jump?",
         _rgb_fade),
    Step("whites-to-colour", 1, "Tape B at 10% changes from neutral white to red with a 4 second fade.",
         "A jump from white to red, or a fade? Were white and red ever lit together? Did green or blue show?",
         _side(NEUTRAL, RED)),
    Step("colour-to-whites", 1, "Tape B at 10% changes from red to cool white with a 4 second fade.",
         "A jump from red to cool white, or a fade? Were they ever lit together? Did the white start neutral and drift cool?",
         _side(RED, COOL)),
    Step("settings-read-back", 0, "With tape A off, each fade setting is written 20 times and read back.",
         "Nothing: no light should show.", _settings_read_back),
)


def prepare(tx: Sender, say: Callable[[str], None] = print) -> dict[int, int]:
    """Both tapes off, no fade time and no extended fade. Returns each driver's fade rate, to put back."""
    tx.send(g.Off(GearBroadcast()))
    rates = {}
    for n in ADDRESSES:
        a = GearShort(n)
        both, extended = tx.send(g.QueryFadeTimeFadeRate(a)), tx.send(g.QueryExtendedFadeTime(a))
        rates[n] = both & 0x0F if isinstance(both, int) and both & 0x0F else 7
        if (isinstance(both, int) and both >> 4) or (isinstance(extended, int) and extended):
            say(f"address {n}: found fade time {both >> 4 if isinstance(both, int) else both} and extended "
                f"fade {extended}. Both are set to none, and stay so.")
        for write in (g.SetFadeTime, g.SetExtendedFadeTime):
            tx.send(g.DTR0(0))
            tx.send(write(a))
        top = tx.send(g.QueryMaxLevel(a))
        say(f"address {n}: MIN {tx.send(g.QueryMinLevel(a))}, MAX {top}, "
            f"physical minimum {tx.send(g.QueryPhysicalMinimum(a))}")
        if isinstance(top, int) and top < MAX_ARC:
            say(f"address {n}: its MAX LEVEL is below {MAX_ARC}, so the fades will stop short at {top}.")
    return rates


def make_safe(tx: Sender, rates: dict[int, int], say: Callable[[str], None] = print) -> None:
    """Both tapes off first, then no fade time, no extended fade, and the fade rate as it was found.

    Every part is tried, whatever fails before it, and Ctrl-C does not interrupt it.
    """
    tx.closing = True
    say("Switching both tapes off and setting the fades back. A few seconds.")
    for cmd in (g.Off(GearBroadcast()),) * 3 + tuple(g.Off(GearShort(n)) for n in ADDRESSES):
        try:
            tx.send(cmd)
            if isinstance(cmd.destination, GearBroadcast):
                break
        except (Exception, SystemExit) as e:
            say(f"An OFF failed: {e}")
    for n in ADDRESSES:
        a = GearShort(n)
        try:
            for value, write in ((0, g.SetFadeTime), (0, g.SetExtendedFadeTime), (rates.get(n, 7), g.SetFadeRate)):
                tx.send(g.DTR0(value))
                tx.send(write(a))
            back, extended = tx.send(g.QueryFadeTimeFadeRate(a)), tx.send(g.QueryExtendedFadeTime(a))
            shown = f"fade time {back >> 4}, fade rate {back & 0x0F}" if isinstance(back, int) else f"{back}"
            ok = isinstance(back, int) and back >> 4 == 0 and extended == 0
            say(f"address {n}: {shown}, extended fade {extended}" + ("" if ok else ". A FADE IS STILL SET: run this script again, or set it in the app with fade <address> 0s."))
        except (Exception, SystemExit) as e:
            say(f"address {n}: could not set the fade back: {e}")
        try:
            level = tx.send(g.QueryActualLevel(a))
        except (Exception, SystemExit) as e:
            level = f"not read ({e})"
        if level == 0:
            say(f"address {n}: off")
        else:
            say(f"address {n}: level reads {level}. IF THE TAPE IS LIT, SWITCH THE 24 V SUPPLY OFF.")


def run_steps(
    tx: Sender,
    names: list[str],
    ask: Callable[[str], str] = input,
    say: Callable[[str], None] = print,
    save: Callable[[list[dict[str, object]]], None] = lambda _: None,
) -> list[dict[str, object]]:
    """Run the named steps in order. Whatever happens, the tapes end off with no fade set.

    `save` is called with the results after each step and at the end, so a run that is cut short
    keeps what it had.
    """
    bench = Bench(tx, say)
    results: list[dict[str, object]] = []
    rates: dict[int, int] = {}
    step: Step | None = None
    try:
        rates = prepare(tx, say)
        for step in STEPS:
            if step.name not in names:
                continue
            say(f"\n== {step.name} (tape {'AB'[step.tape]})\n   {step.does}\n   Watch for: {step.look_for}")
            try:
                answer = ask("   Enter to run it, s to skip it, q to stop: ").strip().lower()
            except EOFError:
                answer = "q"
            if answer == "q":
                break
            if answer == "s":
                results.append({"step": step.name, "skipped": True})
                continue
            bench.samples = []
            step.run(bench)
            say("   Finished. Switching off.")
            tx.send(g.Off(GearShort(step.tape)))
            bench.set_fade(step.tape, 0)
            found = summary(bench.samples)
            result: dict[str, object] = {"step": step.name, "summary": found, "saw": "", "samples": bench.samples}
            results.append(result)
            save(results)
            bench.samples = []
            say(f"   The driver's answers: {json.dumps(found)}")
            try:
                result["saw"] = ask("   What did you see? ")
            except EOFError:
                break
            save(results)
    except (Stopped, KeyboardInterrupt, OSError) as e:
        why = "Ctrl-C" if isinstance(e, KeyboardInterrupt) else str(e)
        say(f"\nStopped: {why}")
        results.append({"stopped": why, "during": step.name if step else None, "samples": bench.samples})
    finally:
        make_safe(tx, rates, say)
        save(results)
    return results


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--list", action="store_true", help="name the steps and send nothing")
    ap.add_argument("--step", action="append", help="run this step only. May be given more than once")
    ap.add_argument("--json", help="also write the answers to this file")
    ap.add_argument("--trace", action="store_true", help="print every hasseb report but idle ones")
    args = ap.parse_args()

    known = [s.name for s in STEPS]
    if args.list:
        for s in STEPS:
            print(f"{s.name:20} tape {'AB'[s.tape]}  {s.does}")
        return 0
    names = args.step or known
    if args.json and os.path.exists(args.json):
        print(f"{args.json} exists. Give a new file name, so an earlier run is kept.")
        return 2
    unknown = [n for n in names if n not in known]
    if unknown:
        print(f"No such step: {', '.join(unknown)}. --list names them.")
        return 2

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
        print("This goes round the app and its safety governor. Ctrl-C switches both tapes off.")
        tx = Sender(bus)

        def save(results: list[dict[str, object]]) -> None:
            if args.json:
                with open(args.json, "w", encoding="utf-8") as f:
                    json.dump({"firmware": list(version), "frames": tx.frames, "steps": results}, f, indent=2)

        save([])  # A file name that cannot be written is found now, not after the run.
        # Ctrl-C, a closed terminal window and `kill` all end the run the same way: tapes off.
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, lambda *_: tx.interrupt())
        run_steps(tx, names, save=save)
        if args.json:
            print(f"written to {args.json}")
    finally:
        device.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
