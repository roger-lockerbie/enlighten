"""Look at tape B's five outputs in 5C, below the app: which address lights which colour, one group scene
against five separate levels, and a long colour change with and without a middle point.

Bench session 3, parts 1, 5 and 6 (docs/BENCH_SESSION_3.md). The app chooses how it sends a colour, so it
cannot show two ways of sending the same one side by side. This script can.

WARNING: this script talks to the hasseb directly. It goes round the app, so nothing here has the safety
governor, the flash limit, the brightness ceiling or Panic. Ctrl-C is its stop: it switches both tapes
off and puts the settings back. Its own limits, which `Sender` enforces on every frame:

  - It sends only what is on its list: queries, DTR loads, a level, OFF, the fade time, a scene level,
    adding an output to group 15 or taking it out, and GO TO SCENE to group 15.
  - A level or a setting goes only to tape B's five outputs, addresses 1 to 5. OFF may go to every driver.
  - No level above arc 170, which is 10% output. A scene is recalled only after its five levels were
    stored by this run and read back.
  - At least 2 seconds between two changes of light. Five levels sent one after another to make one
    colour are one change. The OFF that ends the run is never held.

It borrows scenes 13 and 14 and group 15 on tape B, and puts back what they held. It leaves no fade time.

Each step is one or two slow changes at a low level. Nothing here flashes. All the same, do not run it
near anyone who is sensitive to flashing light without telling them first.

Run it from the repository root, with tape B in 5C at addresses 1 to 5 and the server stopped, so one
program has the hasseb:

    server/.venv/bin/python -m tools.bench_5c --json <a file outside the repository>

`--list` names the steps and `--step NAME` runs one.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field

from dali.address import GearBroadcast, GearGroup, GearShort
from dali.command import Command
from dali.gear import general as g

from server import hasseb as hb
from server import protocol as p
from tools import fade_bench as fb
from tools import read_as_shipped as ras

OUTPUTS = (1, 2, 3, 4, 5)
MAX_ARC = fb.MAX_ARC
GROUP = 15
SLOTS = (13, 14)
OUTPUT_LOCATION = 0x1A  # Memory bank 0: the output's place in the driver, 0 to 4 (docs/research/da5-l.md).
MASK = 255  # A scene that holds nothing.

FADE_NONE, FADE_2S, FADE_4S, FADE_8S = 0, 4, 6, 8  # Fade time settings, from the DALI table.
HALF = 144  # Half the light of arc 170 on the standard curve.

# Five levels, in address order. In the default output order these are a blue with cool white and an
# amber with warm white. Whatever the order is, every output that changes changes by a visible amount.
FIRST = (0, 90, 170, 0, 120)
SECOND = (170, 140, 0, 120, 0)
RED = (170, 0, 0, 0, 0)
BLUE = (0, 0, 170, 0, 0)
MIDDLE = (HALF, 0, HALF, 0, 0)

Levels = tuple[int, int, int, int, int]
Say = Callable[[str], None]
TO_GROUP = (g.SetFadeTime, g.GoToScene)
TO_OUTPUT = (g.SetFadeTime, g.SetExtendedFadeTime, g.SetScene, g.AddToGroup, g.RemoveFromGroup)


def _group(cmd: Command) -> int | None:
    dest = getattr(cmd, "destination", None)
    return dest.group if isinstance(dest, GearGroup) else None


def allowed(cmd: Command) -> bool:
    """True for what this script may send. The exact class is checked, so a subclass is not let in."""
    kind = type(cmd)
    if ras.allowed(cmd):
        return True
    if kind is g.Off:
        return isinstance(cmd.destination, GearBroadcast) or fb._short(cmd) in OUTPUTS
    if kind in (g.GoToScene, g.SetScene) and cmd.param not in SLOTS:
        return False
    if kind in (g.AddToGroup, g.RemoveFromGroup) and cmd.param != GROUP:
        return False
    if kind in TO_GROUP and _group(cmd) == GROUP:
        return True
    if fb._short(cmd) not in OUTPUTS:
        return False
    if kind is g.DAPC:
        return isinstance(cmd.power, int) and 0 <= cmd.power <= MAX_ARC
    return kind in TO_OUTPUT


class Sender(fb.Sender):
    """Every frame goes through here: the list above, the scenes known to be low, and the pause."""

    def __init__(self, bus, now: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep):
        super().__init__(bus, now, sleep)
        self.one_change = False  # The levels going out now are parts of one colour.
        self.low: dict[int, set[int]] = {slot: set() for slot in SLOTS}  # Outputs whose scene read back low.

    def send(self, cmd: Command) -> int | str:
        """Send one command. Returns the answer byte, or the name of what came in its place."""
        kind = type(cmd)
        if not allowed(cmd):
            raise SystemExit(f"refusing to send {cmd!r}: it is not on this script's list")
        if kind is g.GoToScene and self.low[cmd.param] != set(OUTPUTS):
            raise SystemExit(f"refusing to send {cmd!r}: scene {cmd.param} was not stored by this run")
        if kind is g.SetScene:
            self.low[cmd.param].discard(fb._short(cmd))
        lights = kind in (g.DAPC, g.GoToScene, g.Off)
        if lights:
            if kind is not g.Off and not self.one_change:
                self.hold()
            self.last_change = self.now()
        a, b = cmd.frame.as_byte_sequence
        self.busy = True
        try:
            status, data = self.bus.transmit(a, b, bool(cmd.is_query), bool(cmd.sendtwice))
        finally:
            self.busy = False
        self.frames += 1
        if lights:
            self.last_change = self.now()
        if self.stop_asked and not self.closing:
            self.stop_asked = False
            raise KeyboardInterrupt
        if status == p.HASSEB_TIMEOUT:
            raise fb.Stopped(f"the hasseb did not report {kind.__name__}")
        if status != p.REPLY:
            return ras.STATUS.get(status, f"status {status}")
        if kind is g.QuerySceneLevel and cmd.param in SLOTS and data <= MAX_ARC and fb._short(cmd) in OUTPUTS:
            self.low[cmd.param].add(fb._short(cmd))
        return data


@dataclass
class Found:
    """What the outputs held before the run, to put back."""

    in_group: dict[int, bool] = field(default_factory=dict)
    scenes: dict[tuple[int, int], int] = field(default_factory=dict)


@dataclass
class Bench:
    """What the steps use. Everything that reaches the bus goes through `tx`."""

    tx: Sender
    say: Say = print
    now: Levels = (0, 0, 0, 0, 0)
    notes: dict[str, object] = field(default_factory=dict)

    def pause(self, seconds: float) -> None:
        self.tx.sleep(seconds)

    def fade(self, setting: int) -> None:
        """Set the fade time on all five and read it back. One that did not store ends the run."""
        for _ in range(2):
            self.tx.send(g.DTR0(setting))
            self.tx.send(g.SetFadeTime(GearGroup(GROUP)))
            back = [self.tx.send(g.QueryFadeTimeFadeRate(GearShort(n))) for n in OUTPUTS]
            if all(isinstance(b, int) and b >> 4 == setting for b in back):
                return
        raise fb.Stopped(f"fade time {setting} read back as {back}")

    def store(self, slot: int, levels: Levels) -> None:
        """Store five levels as one scene and read them back."""
        for n, v in zip(OUTPUTS, levels, strict=True):
            back: int | str = "not sent"
            for _ in range(2):
                self.tx.send(g.DTR0(v))
                self.tx.send(g.SetScene(GearShort(n), slot))
                back = self.tx.send(g.QuerySceneLevel(GearShort(n), slot))
                if back == v:
                    break
            if back != v:
                raise fb.Stopped(f"address {n}: scene {slot} level {v} read back as {back}")

    def levels(self, levels: Levels, note: str = "") -> None:
        """One colour as up to five levels, one after another. Only the outputs that change are sent."""
        self.tx.hold()
        self.tx.one_change = True
        began = self.tx.now()
        sent = 0
        try:
            # Outputs that rise go first, the largest rise before the rest, as the app sends them.
            moves = [m for m in zip(OUTPUTS, self.now, levels, strict=True) if m[1] != m[2]]
            for n, _, to in sorted(moves, key=lambda m: (m[1] - m[2], m[0])):
                self.tx.send(g.DAPC(GearShort(n), to))
                sent += 1
        finally:
            self.tx.one_change = False
        self.now = levels
        if note:
            self.notes[note] = {"frames": sent, "seconds": round(self.tx.now() - began, 3)}

    def scene(self, slot: int, levels: Levels, note: str) -> None:
        """The same as one GO TO SCENE to the group."""
        self.tx.hold()
        began = self.tx.now()
        self.tx.send(g.GoToScene(GearGroup(GROUP), slot))
        self.now = levels
        self.notes[note] = {"frames": 1, "seconds": round(self.tx.now() - began, 3)}


# The steps.


@dataclass(frozen=True)
class Step:
    name: str
    does: str
    look_for: str
    run: Callable[[Bench], None]


def _outputs(b: Bench) -> None:
    for i, n in enumerate(OUTPUTS):
        b.say(f"   Address {n}")
        b.levels(tuple(150 if j == i else 0 for j in range(5)))  # type: ignore[arg-type]
        b.pause(4)


def _against(setting: int, wait: float) -> Callable[[Bench], None]:
    def run(b: Bench) -> None:
        b.fade(FADE_NONE)
        b.store(SLOTS[0], FIRST)
        b.store(SLOTS[1], SECOND)
        b.levels(FIRST)
        b.pause(2)
        b.fade(setting)
        b.say("   >>> Five levels, there and back.")
        for i, to in enumerate((SECOND, FIRST)):
            b.levels(to, f"levels_{i + 1}")
            b.pause(wait)
        b.pause(2)
        b.say("   >>> One scene, there and back.")
        for i, (slot, to) in enumerate(((SLOTS[1], SECOND), (SLOTS[0], FIRST))):
            b.scene(slot, to, f"scene_{i + 1}")
            b.pause(wait)

    return run


def _long_fade(b: Bench) -> None:
    b.fade(FADE_NONE)
    b.levels(RED)
    b.pause(2)
    b.fade(FADE_8S)
    b.say("   >>> Straight from one to the other, about 8 seconds.")
    b.levels(BLUE, "straight")
    b.pause(10)


def _long_fade_middle(b: Bench) -> None:
    b.fade(FADE_NONE)
    b.levels(RED)
    b.pause(2)
    b.fade(FADE_4S)
    b.say("   >>> Through a middle point at half the light each, about 8 seconds.")
    began = b.tx.now()
    b.levels(MIDDLE, "to_middle")
    b.pause(max(0.0, 4.0 - (b.tx.now() - began)))
    b.levels(BLUE, "from_middle")
    b.pause(6)


STEPS = (
    Step("outputs", "Lights addresses 1 to 5 one at a time, 4 seconds each.",
         "The colour of each, in order. Warm white and cool white look alike apart, so compare the last two.", _outputs),
    Step("scene-or-levels", "Changes one colour to another and back with no fade: first as five levels, then as one group scene.",
         "Do the five levels ripple through other colours on the way? Does the scene change in one moment?",
         _against(FADE_NONE, 3)),
    Step("scene-or-levels-fade", "The same with a 2 second fade.",
         "Can you still see a difference between the two once there is a fade?", _against(FADE_2S, 5)),
    Step("long-fade", "Fades the first output to the third over 8 seconds: red to blue in the usual order.",
         "Does the light dip in the middle?", _long_fade),
    Step("long-fade-middle", "The same 8 seconds, sent as two fades through a middle point.",
         "Is the dip gone? Is there a visible join half way?", _long_fade_middle),
)


def prepare(tx: Sender, found: Found, say: Say = print) -> None:
    """Check that tape B is in 5C, switch off, and note and borrow the group and the two scenes."""
    tx.send(g.Off(GearBroadcast()))
    for i, n in enumerate(OUTPUTS):
        a = GearShort(n)
        kind = tx.send(g.QueryDeviceType(a))
        if kind != 6:
            raise fb.Stopped(f"address {n} answers {kind} for its device type, and 5C needs 6. "
                             "Set tape B to 5C at address 1 with its buttons")
        tx.send(g.DTR1(0))
        tx.send(g.DTR0(OUTPUT_LOCATION))
        place = tx.send(g.ReadMemoryLocation(a))
        say(f"address {n}: output {place + 1 if isinstance(place, int) else place}")
        if isinstance(place, int) and place != i:
            say(f"   It was expected to be output {i + 1}. Carry on, and write down what you see.")
    if _in_group(tx, 0):
        raise fb.Stopped("tape A is in group 15, so a scene sent to that group could light it. "
                         "Take it out in the app first")
    for n in OUTPUTS:
        a = GearShort(n)
        left = _no_extended_fade(tx, n)
        if left != 0 and _no_extended_fade(tx, n) != 0:
            raise fb.Stopped(f"address {n}: an extended fade is set and did not clear, so no change would be instant")
        for slot in SLOTS:
            held = tx.send(g.QuerySceneLevel(a, slot))
            if not isinstance(held, int):
                raise fb.Stopped(f"address {n}: scene {slot} did not read, so it could not be put back")
            found.scenes[(n, slot)] = held
        found.in_group[n] = _in_group(tx, n)
        if not found.in_group[n]:
            tx.send(g.AddToGroup(a, GROUP))
            if not _in_group(tx, n):
                raise fb.Stopped(f"address {n} did not join group {GROUP}")


def _no_extended_fade(tx: Sender, n: int) -> int | str:
    """Clear the extended fade, which counts whenever the fade time is 0. Returns what it reads back."""
    tx.send(g.DTR0(0))
    tx.send(g.SetExtendedFadeTime(GearShort(n)))
    return tx.send(g.QueryExtendedFadeTime(GearShort(n)))


def _in_group(tx: Sender, n: int) -> bool:
    groups = tx.send(g.QueryGroupsEightToFifteen(GearShort(n)))
    if not isinstance(groups, int):
        raise fb.Stopped(f"address {n}: its groups did not read")
    return bool(groups >> (GROUP - 8) & 1)


def make_safe(tx: Sender, found: Found, say: Say = print) -> None:
    """Tapes off first, then no fade time, and the scenes and the group as they were found.

    Every part is tried, whatever fails before it, and Ctrl-C does not interrupt it.
    """
    tx.closing = True
    say("Switching both tapes off and putting the settings back. About 15 seconds.")
    for _ in range(3):
        try:
            tx.send(g.Off(GearBroadcast()))
            break
        except (Exception, SystemExit) as e:
            say(f"An OFF failed: {e}")
    for n in OUTPUTS:
        a = GearShort(n)
        try:
            tx.send(g.DTR0(0))
            tx.send(g.SetFadeTime(a))
            fade = tx.send(g.QueryFadeTimeFadeRate(a))
            left = _no_extended_fade(tx, n)
            if not (isinstance(fade, int) and fade >> 4 == 0) or left != 0:
                say(f"address {n}: A FADE IS STILL SET. Run this script again, or set it in the app.")
            for slot in SLOTS:
                held = found.scenes.get((n, slot))
                if held is None:
                    continue
                tx.send(g.DTR0(held))
                tx.send(g.SetScene(a, slot))
                back = tx.send(g.QuerySceneLevel(a, slot))
                if back != held:
                    say(f"address {n}: scene {slot} held {held} and now reads {back}.")
            if found.in_group.get(n) is False:
                tx.send(g.RemoveFromGroup(a, GROUP))
        except (Exception, SystemExit) as e:
            say(f"address {n}: could not put its settings back: {e}")
        try:
            level = tx.send(g.QueryActualLevel(a))
        except (Exception, SystemExit) as e:
            level = f"not read ({e})"
        if level != 0:
            say(f"address {n}: level reads {level}. IF THE TAPE IS LIT, SWITCH THE 24 V SUPPLY OFF.")


def run_steps(
    tx: Sender,
    names: Sequence[str],
    ask: Callable[[str], str] = input,
    say: Say = print,
    save: Callable[[list[dict[str, object]]], None] = lambda _: None,
) -> list[dict[str, object]]:
    """Run the named steps in order. Whatever happens, the tapes end off with the settings put back."""
    found = Found()
    results: list[dict[str, object]] = []
    step: Step | None = None

    def answer(prompt: str, default: str) -> str:
        try:
            return ask(prompt)
        except EOFError:
            return default

    try:
        prepare(tx, found, say)
        for step in STEPS:
            if step.name not in names:
                continue
            say(f"\n== {step.name}\n   {step.does}\n   Watch for: {step.look_for}")
            choice = answer("   Enter to run it, s to skip it, q to stop: ", "q").strip().lower()
            if choice == "q":
                break
            if choice == "s":
                results.append({"step": step.name, "skipped": True})
                continue
            while True:
                bench = Bench(tx, say)
                step.run(bench)
                tx.send(g.Off(GearBroadcast()))
                bench.fade(FADE_NONE)
                if answer("   Enter to go on, r to see it again: ", "").strip().lower() != "r":
                    break
            result: dict[str, object] = {"step": step.name, "sent": bench.notes, "saw": ""}
            results.append(result)
            save(results)
            result["saw"] = answer("   What did you see? ", "")
            save(results)
    except (fb.Stopped, KeyboardInterrupt, OSError) as e:
        why = "Ctrl-C" if isinstance(e, KeyboardInterrupt) else str(e)
        say(f"\nStopped: {why}")
        results.append({"stopped": why, "during": step.name if step else None})
    finally:
        make_safe(tx, found, say)
        save(results)
    return results


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--list", action="store_true", help="name the steps and send nothing")
    ap.add_argument("--step", action="append", help="run this step only. May be given more than once")
    ap.add_argument("--json", help="also write the answers to this file")
    ap.add_argument("--trace", action="store_true", help="print every hasseb report but idle ones")
    args = ap.parse_args(argv)

    known = [s.name for s in STEPS]
    if args.list:
        for s in STEPS:
            print(f"{s.name:22} {s.does}")
        return 0
    names = args.step or known
    unknown = [n for n in names if n not in known]
    if unknown:
        print(f"No such step: {', '.join(unknown)}. --list names them.")
        return 2
    if args.json and os.path.exists(args.json):
        print("That results file exists. Give a new file name, so an earlier run is kept.")
        return 2

    device = hb.open_real()
    if device is None:
        print("No hasseb found. Check its USB cable, and that the server is not running.")
        return 1
    try:
        bus = hb.Hasseb(device, print if args.trace else None)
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
            print("The results are saved in the file you named.")
    finally:
        device.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
