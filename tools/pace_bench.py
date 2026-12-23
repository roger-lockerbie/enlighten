"""Find out how fast the hasseb carries frames that ask for no report, and how many it loses.

The server asks the hasseb for a report on every frame. The reports come on a 160 ms cycle, which holds
the bench to about 6 frames a second (docs/adr/0026-hasseb-timing.md). A frame written with byte 4 at 0
gets no report, so the next one need not wait. This script sends many of those in a row and counts how
many reach the driver.

How it counts: the lamp goes to level 60, then N STEP UP commands go out with no report, then one query
with a report reads the level. Level 60 + N means none was lost. The light only goes up in a run. It
comes back down at least a second later.

WARNING: this script talks to the hasseb directly. It goes round the app, so nothing here has the safety
governor, the flash limit, the brightness ceiling or Panic. Ctrl-C is its stop: it switches both tapes
off. Its own limits, which `Sender` enforces on every frame:

  - It sends only what is on its list: queries, DTR loads, a level, STEP UP, OFF, and the two fade
    settings, which it sets to none.
  - A level, a step or a setting goes only to the address under test, 0 or 1. OFF may go to both.
  - No level above arc 170, which is 10% output. It uses 60 to 160.
  - At least 1 second between the light going one way and going the other. The OFF that ends the run is
    never held.
  - A send-twice frame always waits for its reports, and never follows a frame that asked for none.
    Send-twice frames written with no wait have locked the hasseb up until its USB was replugged.

Nothing here flashes. All the same, do not run it near anyone who is sensitive to flashing light without
telling them first. It leaves the driver with no fade time and no extended fade.

Run it from the repository root with the server stopped, so one program has the hasseb. It takes about
10 minutes:

    server/.venv/bin/python -m tools.pace_bench --json <a file outside the repository>

`--list` names the steps and `--step NAME` runs one. `--address 0` tests tape A in place of tape B.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time
from collections.abc import Callable, Sequence

from dali.address import GearBroadcast, GearShort
from dali.command import Command
from dali.gear import general as g

from server import hasseb as hb
from server import protocol as p
from tools import fade_bench as fb
from tools import read_as_shipped as ras

ADDRESSES = fb.ADDRESSES
MAX_ARC = fb.MAX_ARC
START = 60
TOP = 160  # START and the longest run.
TURN_S = 1.0

# The slowest gap goes first, so a hasseb that locks up on a short gap has already given the others.
GAPS_MS = (40, 31, 25, 15, 0)
RUNS = ((5, 20), (20, 10), (100, 2))  # Run length, and how many runs of it.
ORDER_RUNS = 10
BAD = 0.10  # Over this share lost, a gap gets no longer runs.
SAME_RATE = 0.95  # Gaps this near the fastest count as equal, and the widest of them is chosen.

# A report asked for behind frames that asked for none comes after they have all gone out. This is how
# much longer to wait for each of them: more than one 160 ms cycle, the slowest they are likely to go.
QUEUE_S = 0.2

POSTED = (g.StepUp, g.DAPC, g.DTR0, g.DTR1, g.DTR2)  # What may go out with no report.
LOADS = (g.DTR0, g.DTR1, g.DTR2)
CONTENTS = (g.QueryContentDTR0, g.QueryContentDTR1, g.QueryContentDTR2)

REPLUG = "the hasseb has stopped answering. Unplug its USB cable, plug it back in, then run this again"

Say = Callable[[str], None]


def allowed(cmd: Command, address: int) -> bool:
    """True for what this script may send. The exact class is checked, so a subclass is not let in."""
    kind = type(cmd)
    short = fb._short(cmd)
    if kind is g.Off:
        return short in ADDRESSES or isinstance(cmd.destination, GearBroadcast)
    if kind is g.DAPC:
        return short == address and isinstance(cmd.power, int) and 0 <= cmd.power <= MAX_ARC
    if kind in (g.StepUp, g.SetFadeTime, g.SetExtendedFadeTime):
        return short == address
    return kind is g.DTR2 or ras.allowed(cmd)


class LockedUp(Exception):
    """The hasseb no longer answers anything, its firmware version included."""


class Bus(hb.Hasseb):
    """The server's own hasseb code, with one addition: a frame that asks for no report."""

    def __init__(self, device: hb.HidDevice, trace: Say | None = None):
        super().__init__(device, trace)
        self.waiting = 0  # Frames written with no report since the last frame that asked for one.

    def post(self, a: int, b: int) -> float:
        """Write one frame that asks for no report. Returns when it was written."""
        wait = self.free_at - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        at = time.monotonic()
        self.waiting += 1
        self.device.write(hb.send_report(self._next(), a, b, False, False))
        return at

    def _answer(self, seq: int, timeout_s: float, done_after_s: float) -> tuple[int, int]:
        try:
            return super()._answer(seq, timeout_s + self.waiting * QUEUE_S, done_after_s)
        finally:
            self.waiting = 0


class Sender(fb.Sender):
    """Every frame goes through here: the list above, the level cap and the pause before a turn."""

    def __init__(
        self,
        bus: Bus,
        address: int,
        now: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ):
        super().__init__(bus, now, sleep)
        self.address = address
        self.top = 0  # The highest level the lamp can be at, whatever was lost.
        self.rising: bool | None = None  # Which way the light last went.

    def wait_until(self, t: float) -> None:
        wait = t - self.now()
        if wait > 0:
            self.sleep(wait)

    def hold(self) -> None:
        """Wait until the light may turn."""
        if self.last_change is not None:
            self.wait_until(self.last_change + TURN_S)

    def _ready(self, cmd: Command, reported: bool) -> bool:
        """Check a command, and hold it if it turns the light. Returns whether it changes the light."""
        kind = type(cmd)
        if not allowed(cmd, self.address):
            raise SystemExit(f"refusing to send {cmd!r}: it is not on this script's list")
        if not reported and kind not in POSTED:
            raise SystemExit(f"refusing to send {cmd!r} with no report")
        if cmd.sendtwice and self.bus.waiting:
            raise SystemExit(f"refusing to send {cmd!r} behind frames that asked for no report")
        if kind is g.Off:
            top, rising = 0, False
        elif kind is g.StepUp:
            top, rising = self.top + 1, True
        elif kind is g.DAPC:
            # A level sent with no report may be lost, so it does not lower what the lamp can be at.
            top, rising = cmd.power if reported else max(self.top, cmd.power), cmd.power > self.top
            if cmd.power == self.top:
                return False
        else:
            return False
        if top > MAX_ARC:
            raise SystemExit(f"refusing to send {cmd!r}: it could pass level {MAX_ARC}")
        if kind is not g.Off and rising != self.rising:
            self.hold()
        self.top, self.rising = top, rising
        self.last_change = self.now()
        return True

    def _stop_if_asked(self) -> None:
        if self.stop_asked and not self.closing:
            self.stop_asked = False
            raise KeyboardInterrupt

    def post(self, cmd: Command) -> float:
        """Send one command with no report asked. Returns when it was written."""
        self._ready(cmd, reported=False)
        a, b = cmd.frame.as_byte_sequence
        self.busy = True
        try:
            at = self.bus.post(a, b)
        finally:
            self.busy = False
        self.frames += 1
        self._stop_if_asked()
        return at

    def send(self, cmd: Command) -> int | str:
        """Send one command and wait for its report. Returns the answer byte, or what came instead."""
        moved = self._ready(cmd, reported=True) or self.bus.waiting > 0
        a, b = cmd.frame.as_byte_sequence
        self.busy = True
        try:
            status, data = self.bus.transmit(a, b, bool(cmd.is_query), bool(cmd.sendtwice))
        finally:
            self.busy = False
        self.frames += 1
        if moved:  # A report is the latest that this frame, and any before it, can have gone out.
            self.last_change = self.now()
        self._stop_if_asked()
        if status == p.REPLY:
            return data
        if status == p.HASSEB_TIMEOUT:
            if not self.closing:
                self.check_alive()
            raise fb.Stopped(f"the hasseb did not report {type(cmd).__name__}")
        return ras.STATUS.get(status, f"status {status}")

    def check_alive(self) -> None:
        """Ask for the firmware version, twice if need be. No answer means the hasseb has locked up."""
        self.busy = True
        try:
            alive = any(self.bus.firmware_version() is not None for _ in range(2))
        finally:
            self.busy = False
        self._stop_if_asked()
        if not alive:
            raise LockedUp(REPLUG)

    def closing_query(self, cmd: Command) -> tuple[int | str, bool]:
        """The query that ends a run, and whether its first try was answered. It shows that the hasseb
        still answers. If the query itself was lost it is asked again, and the run has no time."""
        try:
            return self.send(cmd), True
        except fb.Stopped:
            return self.send(cmd), False

    def level(self) -> int:
        """The driver's level. A driver that gives none, twice, ends the run."""
        for _ in range(2):
            answer = self.send(g.QueryActualLevel(GearShort(self.address)))
            if isinstance(answer, int):
                return answer
        raise fb.Stopped(f"address {self.address} did not give its level: {answer}")


def go_to_start(tx: Sender) -> None:
    """The start level, confirmed and read back."""
    for _ in range(2):
        tx.send(g.DAPC(GearShort(tx.address), START))
        found = tx.level()
        if found == START:
            return
    raise fb.Stopped(f"address {tx.address}: asked for level {START} and it reads {found}")


def prepare(tx: Sender, say: Say = print) -> None:
    """Both tapes off, then no fade on the one under test, read back. Its limits must allow the run."""
    n, a = tx.address, GearShort(tx.address)
    tx.send(g.Off(GearBroadcast()))
    for name, write, query, shift in (
        ("fade time", g.SetFadeTime, g.QueryFadeTimeFadeRate, 4),
        ("extended fade", g.SetExtendedFadeTime, g.QueryExtendedFadeTime, 0),
    ):
        for _ in range(2):
            tx.send(g.DTR0(0))
            tx.send(write(a))
            back = tx.send(query(a))
            if isinstance(back, int) and back >> shift == 0:
                break
        else:
            raise fb.Stopped(f"address {n}: {name} 0 read back as {back}")
    low, high = tx.send(g.QueryMinLevel(a)), tx.send(g.QueryMaxLevel(a))
    say(f"address {n}: no fade set, MIN {low}, MAX {high}")
    if not (isinstance(low, int) and isinstance(high, int) and low <= START and high >= TOP):
        raise fb.Stopped(
            f"the count needs levels {START} to {TOP}, and address {n} has MIN {low} and MAX {high}. "
            "Change them in the app first"
        )


def calibrate(tx: Sender, say: Say = print) -> dict[str, float]:
    """Check that one STEP UP is one level, then time frames that wait for their reports."""
    go_to_start(tx)
    for _ in range(5):
        tx.send(g.StepUp(GearShort(tx.address)))
    found = tx.level()
    if found != START + 5:
        raise fb.Stopped(
            f"5 confirmed STEP UPs from level {START} gave level {found}, so steps cannot be counted here"
        )
    times = []
    began = tx.now()
    for _ in range(10):
        tx.sleep(hb.MIN_GAP_S)  # The gap the server keeps. It is not part of the frame's own time.
        t = tx.now()
        tx.level()
        times.append(tx.now() - t)
    out = {
        "frame_s": round(sum(times) / len(times), 4),
        "rate": round(len(times) / (tx.now() - began), 1),
    }
    say(f"With every frame confirmed: {out['rate']} frames a second, {out['frame_s'] * 1000:.0f} ms a frame.")
    return out


def burst(
    tx: Sender, cmds: Sequence[Command], gap_s: float, query: Command
) -> tuple[int | str, float | None, float]:
    """Write the commands with no report, each this long after the one before, then a confirmed query.

    Returns the answer, the time from the first write to the query's report (None if the query had to be
    asked again), and the time from the first write to the last.
    """
    first = last = tx.post(cmds[0])
    for cmd in cmds[1:]:
        tx.wait_until(last + gap_s)
        last = tx.post(cmd)
    tx.wait_until(last + gap_s)
    answer, timed = tx.closing_query(query)
    return answer, tx.now() - first if timed else None, last - first


def count_run(tx: Sender, length: int, gap_s: float, frame_s: float) -> dict[str, object]:
    """One run: from the start level, this many STEP UPs with no report, then read the level."""
    a = GearShort(tx.address)
    go_to_start(tx)
    level, took, span = burst(tx, [g.StepUp(a)] * length, gap_s, g.QueryActualLevel(a))
    first = level
    if level != START + length:
        level = tx.level()  # Ask again: a step that shows only now was late, not lost.
    counted = level - START
    return {
        "length": length,
        "sent": length,
        "counted": counted,
        "lost": max(0, length - counted),
        "extra": max(0, counted - length),
        "late": max(0, level - first) if isinstance(first, int) else 0,
        "seconds": None if took is None else round(took - frame_s, 4),
        "write_span_s": round(span, 4),
    }


def tally(runs: list[dict[str, object]], length: int) -> dict[str, object]:
    """All the runs of one length together. The rate is of steps that arrived."""
    these = [r for r in runs if r["length"] == length]
    timed = [r for r in these if r["seconds"] is not None]
    seconds = sum(r["seconds"] for r in timed)
    out: dict[str, object] = {"length": length, "runs": len(these)}
    for key in ("sent", "counted", "lost", "extra", "late"):
        out[key] = sum(r[key] for r in these)
    out["rate"] = round(sum(r["counted"] for r in timed) / seconds, 1) if seconds > 0 else None
    out["wrote_every_ms"] = round(1000 * sum(r["write_span_s"] for r in these) / (len(these) * (length - 1)), 1)
    return out


def too_many(*counts: dict[str, object]) -> bool:
    """Over 10% lost in any of these, leaving out counts of under 20 frames, where one is too coarse."""
    return any(c["sent"] >= 20 and c["lost"] > BAD * c["sent"] for c in counts)


def order_loads(i: int) -> list[tuple[int, int]]:
    """Run i of the order check, as (register, value). Every other run loads one register three times:
    only that shows two frames changing places, because the three registers do not affect each other."""
    values = [(11 + 37 * i + 85 * k) % 256 for k in range(3)]
    registers = [(i // 2 + k) % 3 for k in range(3)] if i % 2 == 0 else [(i // 2) % 3] * 3
    return list(zip(registers, values))


def order_check(tx: Sender, gap_s: float) -> dict[str, object]:
    """Three register loads with no report, then read the registers. No light."""
    a = GearShort(tx.address)
    out: dict[str, object] = {"runs": 0, "wrong": []}
    for i in range(ORDER_RUNS):
        loads = order_loads(i)
        want = dict(loads)
        queries = {r: CONTENTS[r](a) for r in want}
        first, *rest = want
        answer, _, _ = burst(tx, [LOADS[r](v) for r, v in loads], gap_s, queries[first])
        found = {first: answer} | {r: tx.send(queries[r]) for r in rest}
        out["runs"] += 1
        if found != want:
            out["wrong"].append({"sent": loads, "read": sorted(found.items())})
    return out


def measure_gap(tx: Sender, gap: dict[str, object], frame_s: float, say: Say) -> None:
    """Everything at one gap. `gap` is filled in as it goes, so a run cut short keeps what it had."""
    ms, runs = gap["gap_ms"], gap["runs"]
    gap["order"] = order = order_check(tx, ms / 1000)
    say(f"   register loads: {order['runs'] - len(order['wrong'])} of {order['runs']} runs read back right")
    for length, repeats in RUNS:
        gap["during"] = f"runs of {length}"
        for _ in range(repeats):
            runs.append(count_run(tx, length, ms / 1000, frame_s))
            total = tally(runs, length)
            gap["lengths"] = [t for t in gap["lengths"] if t["length"] != length] + [total]
            if too_many(runs[-1], total):
                gap["stopped_early"] = True
                break
        say(f"   runs of {length}: {total['sent']} sent, {total['counted']} counted, {total['lost']} lost, "
            f"{rate_text(total['rate'])}")
        if gap["stopped_early"]:
            say(f"   Over {BAD:.0%} lost, so there are no more runs at {ms} ms.")
            return
    gap["finished"] = True


def rate_text(rate: object) -> str:
    return "not timed" if rate is None else f"{rate} frames a second"


def clean(gap: dict[str, object]) -> bool:
    """Every run done, every frame counted once and in its place."""
    return (
        gap["finished"]
        and not gap["order"]["wrong"]
        and not any(t[key] for t in gap["lengths"] for key in ("lost", "extra", "late"))
        and gap["lengths"][-1]["rate"] is not None
    )


def best_gap(gaps: list[dict[str, object]]) -> dict[str, object] | None:
    """The fastest gap with no losses. Of gaps that are as fast, the widest: it leaves the fewest frames
    waiting in the hasseb, so a stop gets through soonest. The longest runs give the truest rate."""
    good = [x for x in gaps if clean(x)]
    if not good:
        return None
    fastest = max(x["lengths"][-1]["rate"] for x in good)
    return max((x for x in good if x["lengths"][-1]["rate"] >= SAME_RATE * fastest), key=lambda x: x["gap_ms"])


def ramp(tx: Sender, begin: int, end: int, seconds: float, gap_s: float | None) -> int | str:
    """One leg, one way. With a gap, one frame a level and no reports. With none, confirmed frames, each
    with the level the leg has reached by then. Ends with a confirmed read of the level."""
    a = GearShort(tx.address)
    tx.hold()
    if gap_s is not None:
        way = 1 if end > begin else -1
        levels = [g.DAPC(a, arc) for arc in range(begin + way, end + way, way)]
        return burst(tx, levels, gap_s, g.QueryActualLevel(a))[0]
    t0 = tx.now()
    arc = begin
    while arc != end:
        arc = round(begin + (end - begin) * min(1.0, (tx.now() - t0) / seconds))
        tx.send(g.DAPC(a, arc))
    return tx.level()


def look(tx: Sender, best: dict[str, object], ask: Callable[[str], str], say: Say) -> dict[str, object]:
    """The same ramp twice, in the same time: with confirmed frames, then at the best gap."""
    seconds = (TOP - START) / best["lengths"][-1]["rate"]
    out: dict[str, object] = {"gap_ms": best["gap_ms"], "leg_s": round(seconds, 1), "ramps": []}
    for which, gap_s in (("first", None), ("second", best["gap_ms"] / 1000)):
        go_to_start(tx)
        frames = tx.frames
        pace = "every frame confirmed" if gap_s is None else f"no reports, {best['gap_ms']} ms apart"
        say(f"   The {which} ramp, {pace}: up, then down.")
        ends = [ramp(tx, START, TOP, seconds, gap_s), ramp(tx, TOP, START, seconds, gap_s)]
        seen: dict[str, object] = {"ramp": which, "pace": pace, "frames": tx.frames - frames, "ended_at": ends}
        out["ramps"].append(seen)
        seen["smooth"] = ask(f"   Did the {which} ramp look smooth? ")
    out["better"] = ask("   Which looked better: first, second or the same? ")
    return out


STEPS = {f"gap-{ms}": f"Counts the frames lost with {ms} ms from one write to the next." for ms in GAPS_MS}
STEPS["look"] = "Two ramps to compare by eye: confirmed frames, then the best gap with no losses."


def verdict(results: dict[str, object]) -> str:
    """One line: the best gap, its frames a second and its losses."""
    counted = [x for x in results["gaps"] if x["lengths"]]
    best = best_gap(counted)
    if best is not None:
        sent = sum(t["sent"] for t in best["lengths"])
        return (
            f"best gap {best['gap_ms']} ms, {best['lengths'][-1]['rate']} frames a second, none lost in {sent}. "
            f"With every frame confirmed: {results['confirmed']['rate']} frames a second."
        )
    if not counted:
        return "nothing was counted."

    def lost(x: dict[str, object]) -> tuple[int, int]:
        return sum(t["lost"] for t in x["lengths"]), sum(t["sent"] for t in x["lengths"])

    least = min(counted, key=lambda x: lost(x)[0] / lost(x)[1])
    return (
        f"no gap finished with nothing lost or out of place. The best was {least['gap_ms']} ms, "
        f"{lost(least)[0]} of {lost(least)[1]} lost, {rate_text(least['lengths'][-1]['rate'])}."
    )


def table(results: dict[str, object]) -> list[str]:
    """The counts as lines of text, then a line for anything the counts do not show."""
    lines = ["gap ms  run of  sent  counted  lost  frames/s  wrote every"]
    notes = []
    for x in results["gaps"]:
        for t in x["lengths"]:
            rate = "-" if t["rate"] is None else t["rate"]
            lines.append(
                f"{x['gap_ms']:6}  {t['length']:6}  {t['sent']:4}  {t['counted']:7}  {t['lost']:4}  {rate:>8}  "
                f"{t['wrote_every_ms']:8} ms"
            )
        if x["stopped_early"]:
            notes.append(f"{x['gap_ms']} ms: over {BAD:.0%} lost, so it had no longer runs.")
        for key, what in (("late", "came late"), ("extra", "more than were sent")):
            if any(t[key] for t in x["lengths"]):
                notes.append(f"{x['gap_ms']} ms: {sum(t[key] for t in x['lengths'])} steps {what}.")
        if x["order"] and x["order"]["wrong"]:
            notes.append(f"{x['gap_ms']} ms: {len(x['order']['wrong'])} of {x['order']['runs']} runs of "
                         "register loads read back wrong.")
    return lines + notes


def make_safe(tx: Sender, say: Say = print) -> None:
    """Both tapes off, confirmed, then their levels read. Every part is tried, whatever fails before it,
    and Ctrl-C does not interrupt it. It sets nothing: the fades were set to none at the start."""
    tx.closing = True
    say("Switching both tapes off.")
    for cmd in (g.Off(GearBroadcast()),) * 3 + tuple(g.Off(GearShort(n)) for n in ADDRESSES):
        try:
            tx.send(cmd)
            if isinstance(cmd.destination, GearBroadcast):
                break
        except (Exception, SystemExit) as e:
            say(f"An OFF failed: {e}")
    for n in ADDRESSES:
        try:
            level = tx.send(g.QueryActualLevel(GearShort(n)))
        except (Exception, SystemExit) as e:
            level = f"not known ({e})"
        if level == 0:
            say(f"address {n}: off")
        else:
            say(f"address {n}: level {level}. IF THE TAPE IS LIT, SWITCH THE 24 V SUPPLY OFF.")


def run_steps(
    tx: Sender,
    names: Sequence[str],
    ask: Callable[[str], str] = input,
    say: Say = print,
    save: Callable[[dict[str, object]], None] = lambda _: None,
) -> dict[str, object]:
    """Run the named steps. Whatever happens, the tapes end off and the summary is printed.

    `save` is called with the results after each step and at the end, so a run that is cut short keeps
    what it had.
    """
    results: dict[str, object] = {
        "address": tx.address, "confirmed": None, "gaps": [], "look": None, "stopped": None, "verdict": "",
    }  # fmt: skip
    during = "the set-up"

    def answer(prompt: str, default: str = "") -> str:
        try:
            return ask(prompt).strip()
        except EOFError:
            return default

    try:
        say(f"Tape {'AB'[tx.address]} goes to a low level and steps up a little, many times. No need to watch.")
        if answer("Enter to start, q to stop: ", "q").lower() == "q":
            return results
        prepare(tx, say)
        results["confirmed"] = confirmed = calibrate(tx, say)
        for ms in GAPS_MS:
            during = f"gap-{ms}"
            if during not in names:
                continue
            say(f"\n== {during}\n   {STEPS[during]} Up to 2 minutes.")
            gap: dict[str, object] = {
                "gap_ms": ms, "finished": False, "stopped_early": False, "during": "the register loads",
                "order": None, "lengths": [], "runs": [],
            }  # fmt: skip
            results["gaps"].append(gap)
            measure_gap(tx, gap, confirmed["frame_s"], say)
            save(results)
        if "look" in names:
            during = "look"
            best = best_gap(results["gaps"])
            say(f"\n== look\n   {STEPS['look']}")
            if best is None:
                say("   Skipped: no gap was free of losses, so there is nothing to compare.")
            else:
                say(f"   Watch tape {'AB'[tx.address]}. Look for steps you can see, on the way up and down.")
                if answer("   Enter to run it, s to skip it: ", "s").lower() != "s":
                    results["look"] = look(tx, best, answer, say)
    except (fb.Stopped, LockedUp, KeyboardInterrupt, OSError) as e:
        tx.closing = True  # From here a second Ctrl-C does nothing.
        why = "Ctrl-C" if isinstance(e, KeyboardInterrupt) else str(e)
        if results["gaps"] and during.startswith("gap-"):
            during += f", {results['gaps'][-1]['during']}"
        results["stopped"] = {"why": why, "during": during}
        say(f"\nStopped during {during}: {why}.")
    finally:
        make_safe(tx, say)
        results["verdict"] = verdict(results)
        save(results)
        if results["gaps"]:
            say("\n" + "\n".join(table(results)))
        say(f"\nVerdict: {results['verdict']}")
        if results["stopped"]:
            say(f"It did not finish. Stopped during {results['stopped']['during']}: {results['stopped']['why']}.")
    return results


def main(argv: Sequence[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--list", action="store_true", help="name the steps and send nothing")
    ap.add_argument("--step", action="append", help="run this step only. May be given more than once")
    ap.add_argument("--address", type=int, choices=ADDRESSES, default=1, help="0 is tape A, 1 is tape B (default 1)")
    ap.add_argument("--json", help="also write the results to this file")
    ap.add_argument("--trace", action="store_true", help="print every hasseb report but idle ones")
    args = ap.parse_args(argv)

    if args.list:
        for name, does in STEPS.items():
            print(f"{name:8} {does}")
        return 0
    names = args.step or list(STEPS)
    unknown = [n for n in names if n not in STEPS]
    if unknown:
        print(f"No such step: {', '.join(unknown)}. --list names them.")
        return 2
    if set(names) == {"look"}:
        print("The look step needs a gap that was counted in the same run. Add one, such as --step gap-31.")
        return 2
    if args.json and os.path.exists(args.json):
        print("That results file exists. Give a new file name, so an earlier run is kept.")
        return 2

    device = hb.open_real()
    if device is None:
        print("No hasseb found. Check its USB cable, and that the server is not running.")
        return 1
    bus = Bus(device, print if args.trace else None)
    try:
        version = bus.firmware_version()
        if version is None:
            print(f"No firmware version: {REPLUG}.")
            return 1
        print(f"hasseb firmware {version[0]}.{version[1]}")
        print("This goes round the app and its safety governor. Ctrl-C switches both tapes off.")
        tx = Sender(bus, args.address, time.monotonic, time.sleep)

        def save(results: dict[str, object]) -> None:
            if args.json:
                with open(args.json, "w", encoding="utf-8") as f:
                    json.dump({"firmware": list(version), "frames": tx.frames, **results}, f, indent=2)

        save({})  # A file name that cannot be written is found now, not after the run.
        # Ctrl-C, a closed terminal window and `kill` all end the run the same way: tapes off.
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, lambda *_: tx.interrupt())
        run_steps(tx, names, input, print, save)
        if args.json:
            print("The results are saved in the file you named.")
    finally:
        device.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
