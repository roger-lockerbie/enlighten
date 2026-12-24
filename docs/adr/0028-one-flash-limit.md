# ADR 0028: one flash limit in place of the rate guard

Status: accepted. The owner approved the list below on 2026-12-24.

Supersedes ADR 0005 (the rate guard's part), 0015, 0016, 0019 and 0022, the rate guard's parts of 0011, 0020 and 0025, and the one-second window of 0026.

Date: 2026-12-24

## Context

The rate guard was built before any driver was on a bench. It took the worst case for everything it did not know, and each review closed another gap. After the second bench session it cost more than it protected:

- Every fade on a colour driver was refused, so none of the ten effects ran in C5.
- One address changed at a time, and the others waited until it had stopped. A colour on tape B in 5C is five addresses, which took about 6 s.
- Every large change waited 1.3 to 2.3 s, and a colour with its level took 4.6 s.

The bench is there to find out what the drivers and tapes can do. The owner asked for the guard to stop limiting performance or responsiveness, was shown each rule with its cost and what would be given up, and approved the change. The second bench session had measured the fades and how the driver takes its colours, so most of what the rules stood in for is known.

## Decision

### What went

| Rule                                                                        | What happens now                                                        |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Fades refused on colour drivers                                             | They run                                                                |
| One address changes at a time                                               | Any number                                                              |
| Only OFF to a group or to all                                               | Any command the rule table allows                                       |
| One large step a light every 2 s, one in the room every 1 s                 | Gone                                                                    |
| Colour first, a wait, then the level                                        | One transaction                                                         |
| Fade settings read back after every write                                   | Taken from what was written. A scan reads them                          |
| One swing a second, and the `rate` unlock for two or three                  | The one limit below. No unlock                                          |
| Small reversals held to three a second, fast patterns stopped after 5 s     | Gone                                                                    |
| Sliders on colour drivers move in steps                                     | A DAPC sequence, as on any driver                                       |
| Group commands refused after a group change until a scan                    | The governor follows the groups it writes                               |
| 2 s holds after a connect, after a simulator change and before a plan check | Gone. While simulated gear is being rebuilt, its own addresses are held |

### What stayed

The brightness ceiling, panic, RESET behind its unlock and once in 10 s, unverified gear taking only levels and OFF, and the refusal of commands that could damage a driver's set-up.

### The one limit

No light, and not the room, makes more than three full flashes in any one second. Strong red coming and going is counted the same way, on its own. This is the published threshold (WCAG 2.3.1). It holds nothing that is slower than strobing.

It counts changes, not samples:

- A **change** is what one transaction does to a light: the light just before its first command, and the light it is heading for after its last. A colour with its level is one change, however many frames it takes. A second level or a second colour for the same output in one transaction starts another change. So does a level that brings in a waiting colour when another colour follows it.
- A **turn** is a change that takes the light the other way from the turn before, by 10% or more of the brighter light. Two turns make a flash.
- A transaction that would make a seventh turn in one second is refused with the time at which it would pass.
- A fade that the next change cuts short counts for the part that ran. A colour fade that dips on its way is still one change.
- Red is strong when it makes up 80% of the light's drive or more.
- In the room, what a change does at once counts as well as its end, because another light may be fading the other way.
- A transaction that only switches off is never refused.

Gear the scan could not read counts one turn for each command that reaches it. So does gear the scan may have missed, for a group or a broadcast, until a scan settles it. When one of tape B's five outputs is unread, the five count as one unread light. A frame that fails on its way leaves the gear unread, and in every group if the frame could change its groups. The room is then added up twice, and either sum can refuse. One leaves unread gear out, because a light taken to be on, and not on, would hide what the others do. The other has it as modelled, because while one light fades up, each step down of another is a flash, and a sum without the fade does not show it. No query gives a driver's last active level, so going to it leaves the light not known until this session has set a level.

`src/safety/rate/flash.ts` is the whole of it.

### The ceiling on hardware

The ceiling used to count a colour driver on hardware as every channel full. It now trusts a whole colour this session set, a scene stored with one, and the side the driver says it lights by. A scan, a fault, a RESET and an address move put it back to the brightest mix. The ceiling is best effort, as before.

## Why keep a limit at all

It stops nothing except strobing, so it costs the bench nothing. At six frames a second the hasseb can only just reach three flashes a second. If frames can go without waiting for a report, the bus could flash a tape about 16 times a second, which is in the range most likely to trigger a seizure. The project will be shared and made public.

## What was given up

- The app allows on and off up to three times a second for as long as something runs.
- Fast colour swaps at equal brightness are not stopped, apart from strong red.
- The limit trusts the model of the drivers instead of assuming the worst.
- A driver that had no power during the scan can react to a group command without being counted.
- Switching off can add to a flash already under way. In the room it can make a fourth, when two lights are switched off one after the other while a third fades up. It cannot go on, because a light has to come on again first.
- On the hasseb, where a frame goes out between its write and its report is not known. Turns are timed by the report, so seven turns noted over a second can have been up to about 0.15 s closer together on the tape.

## Open: a flash inside one colour change in 5C

In 5C a colour is up to five frames, and a change is counted from its start to its end. Going from one white to the other at one level, the output that rises goes first, so the light doubles and comes back. That is a full flash, and the limit does not see it. Swapped as fast as the hasseb goes, the two whites made 3.5 to 4 flashes in the worst second. With frames sent faster it would be many more.

It could be counted: a turn inside a transaction when one frame reverses the light by 10% or more. That would hold such swaps to three a second, and nothing slower. The list the owner approved says one colour change is one change, so this waits for the owner (`docs/SECURITY_FINDINGS.md` S12b-1). It has to be settled before faster sending is built.

## How it is tested

`tests/properties/rate.prop.test.ts` sends streams built to flash: up and down as fast as the bus goes, by short address, group, broadcast, scene and raw frame, with colours, cut fades, several changes in one transaction, group changes and lost frames, on the simulator, on hardware and through a transport as slow and uneven as the hasseb. `tests/harness/checker.ts` measures the light the simulated drivers put out and shares no code with the limit. With the limit loosened to four and a half flashes a second, four of the properties fail within three cases.

The same file holds the other half of the promise: with no fade running, a change that comes 170 ms or more after the one before is never held, and a stream of small moves goes at the speed of the bus.

## Consequences

- SPEC S3, BRIEF S3 and the project rules in `CLAUDE.md` change with this.
- `FADE_BEHAVIOUR_CONFIRMED`, the holding rules and the question about whether the operator can see the lights are gone.
- S9-P1, the disagreement between the old guard and its checker, goes with them.

## Open: more than three flashes, with a fade running

Long runs of random streams on hardware, and a review that built streams to do it, found three ways past three flashes that are left. Each needs a fade under way. Random streams met them four times in 384,000. They are not accepted. They wait for the owner, and the property tests still fail on them.

- **The hasseb's timing (S12b-P5).** A report comes 121 to 173 ms after the write, and where in that time the frame goes out is not known. While one light fades, another that steps the other way as fast as the bus goes makes a dip at each step, and its size depends on that time. The limit takes one time, so it misses some. With every driver known, 23 runs of 60 in 5C went over three flashes, and the worst second had five and a half. With both tapes it was about one run in seven, and four flashes. Judging each step at the earliest and the latest time would close it. It would also refuse some steps that make no flash. Measuring when the hasseb sends would settle most of it.
- **Five outputs in 5C (S12b-P6).** Switching one output off as others fade adds a turn, and switching off is never refused. The list above says it can make a fourth flash. Switched off one by one, the five outputs made a fifth on DALI's own pace. A fade that was rising when it was judged can then be cut short by the next change, and end lower.
- **A frame that is lost on its way (S12b-P4, S12b-E1).** Its driver is not where the model has it until a scan. The second sum of the room does not help, because it adds up the wrong model. With a lost SET FADE TIME, half the runs at the hasseb's pace went over and nothing was refused. The failure stops every effect and shows the driver as not verified, so it takes a person who carries on without "Scan again". A rescan by itself was tried and taken out: it cut levels a person sent, and could lose count of a driver (S12b-F1, S12b-F2).
