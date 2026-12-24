# ADR 0026: the hasseb's timing, as measured

Status: accepted. The one-second window is superseded by ADR 0028.

Date: 2026-12-22

## Context

The hardware server and the bus model were built from python-dali's driver and the hasseb's published firmware, with no unit to try. SPEC section 9 gave the server a 250 ms timeout for a frame. The bus model gives a frame DALI's own time: about 31 ms a command and 59 ms a send-twice pair.

Hardware day (Stage 12, 2026-12-22) measured the hasseb USB DALI Master, firmware 2.3:

- It reports on a 160 ms cycle, five of its 32 ms USB polls. A frame's report comes 121 to 173 ms after the write, whether a command, an answered query or a query to an empty address.
- A send-twice frame is reported twice, once for each copy, with one sequence number. The second report comes 294 to 323 ms after the write.
- A frame written with "no reply expected" gets no report at all.
- The firmware version reply does not carry the request's sequence number.
- Send-twice frames written back to back with no wait lost reports, and then the unit took frames and reported nothing until its USB was replugged.
- With every frame confirmed the bench carries about 6 frames a second. The server's 20 ms gap between frames does not change that.

The project's rule is that the simulated bus is never faster than the real one. Two places broke it on Hardware and Both. The scheduler told the governor a frame reached the gear 14.2 ms after it was handed to the transport, up to about 160 ms before the hasseb can have sent it. And the governor predicted the later frames of a transaction 31 ms apart.

## Decision

### The server

- Every frame asks for a report, so every frame is confirmed.
- The timeout is 0.4 s for a frame and 0.7 s for a send-twice frame.
- For a send-twice frame the server waits for the second report: a report sooner than 0.25 s after the write is kept and the wait goes on. If only an early report came by the timeout, the frame counts as sent.
- The firmware version reply is matched by its kind alone.
- The device is closed before the worker thread ends at exit.

### The scheduler tells the governor the latest time

With `observeAtResult`, set for the hardware connection, the scheduler tells the gate a frame arrived when its result came back, and never earlier than one frame time after it started. A result is the latest the frame can have gone out. What the governor holds after a light change is counted from that time, so a slow transport cannot shorten it. The shadow follows the same time, so it is never ahead of the tape.

A judgement still predicts a new transaction's first frame at the earliest it could go. Earliest for the new change and latest for the last one is the safe pairing between transactions: the true gap is never less than the one the governor counted.

Inside one transaction it is not that tight. The pace bounds the time from one write to the next, and where a frame goes out between its write and its report is not known, so two frames of a transaction can be up to about 150 ms closer on the wire than predicted. The hard-step rule has room for that: each range runs 300 ms past the step. The one-second swing window and the unlocked 360 ms spacing have 40 ms of margin only. On Hardware the holding rules let one light change go at a time, which keeps this to theory. The write-to-wire delay is on the list to measure.

One kind of check needs the other side. Gear is deaf for a time after a RESET, and whether it heard a frame is judged by the earliest the frame can have gone out. The scheduler passes that time too, and the governor uses it for those checks alone.

The simulated bus knows the true time and is unchanged.

### The hardware governor predicts at the hasseb's pace

`BusTiming` gains `frameMinMs` and `twiceMinMs`: the least time a transport takes over a frame and over a send-twice pair. `HASSEB_PACE` is 120 and 290 ms, a little under the least measured, so a prediction is never later than the bench. The engine gives it to the hardware governor only.

The hardware scheduler holds to the same pace: an approved frame starts no sooner than the pace, and its settling time, after the last one started. On the unit measured this costs nothing, since its reports come later than that. It is there so that a hasseb that answers sooner (other firmware, or a fake one) cannot bring a later frame of a transaction forward of where the governor judged it. The security review found that without it a light change could come about 190 ms inside the 2 s the hard-step rule keeps.

Panic's two frames do not wait for the pace.

### Panic on the real hasseb

SPEC S4.3 asks for panic's OFF on the bus within 100 ms when the bus is idle. Through the hasseb that is not met, and could not have been: the server sends TERMINATE, waits for its report (121 to 173 ms), waits its 20 ms gap, and then writes OFF. With the measured delays on a fake unit the OFF is written about 180 ms after the stop starts when the bus is idle, and about 490 ms after when a send-twice frame is in flight. On the bench all four stops put the tape out with no delay the owner could see.

Sending OFF before TERMINATE would take about 170 ms off each case. The owner chose to keep the order S4.3 states, TERMINATE then OFF (2026-12-22). S4.3 and the manual now give these figures in place of the 100 ms.

## Consequences

- On Hardware and Both the governor's times are no longer ahead of the bench.
- The 100 ms that SPEC S4.3 and the manual (HW-01) used to state does not hold through the hasseb. Both now state about 180 ms idle and about 490 ms with a send-twice frame in flight. Timing it on the bench is still on the hardware list.
- The safety profile, about 12 frames a driver with four send-twice writes, takes about 3 s a driver.
- The simulator in Simulator mode keeps DALI's timing, about 32 commands a second. A sequence or effect that needs more than about 6 frames a second will run slower on the bench than in the simulator. The design pages do not warn of this yet.

## Left for later

- A fast path. A command sent without waiting for its report can be followed at once, but 1 of 175 was lost or late in one test. It needs its own measurement before anything rests on it.
- A warning on the design pages when a sequence or effect needs more frames a second than the hasseb carries.
- Whether the exit crash on macOS is gone, on the real unit.
