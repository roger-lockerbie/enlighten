# ADR 0028: one flash limit in place of the rate guard

Status: accepted. The owner approved the list below on 2026-12-24, and decided the same day that the light between two outputs of tape B in 5C counts.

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

It counts steps, not samples:

- A **step** is what the commands of one transaction do to a light when they go to the same gear, one after another: the light just before the first, and the light it is heading for after the last. One driver's colour with its level is one step, however many frames it takes. Tape B in 5C is five outputs, so a colour there is a step for each output it changes, and the light between them counts. Two tapes changed in one transaction are two steps to the room.
- A second level or a second colour for the same output in one transaction starts another change, with steps of its own. So does a level that brings in a waiting colour when another colour follows it.
- A **turn** is a step that takes the light the other way from the turn before, by 10% or more of the brighter light. Two turns make a flash. Each turn is timed by its own frame.
- A transaction that would make a seventh turn in one second is refused with the time at which it would pass. That time is tried before it is given. The few that make the turns by themselves have no such time. A colour on tape B is then tried with its outputs in the other order, which passes.
- A fade that the next change cuts short counts for the part that ran. One driver's colour fade that dips on its way is still one change.
- Where some outputs of one light rise as others fall, the light on the way counts, in that light and in the room, with each turn dated where the light passed the 10%. A fade is a straight line in arc level, so two outputs that cross are dark half way. Two different lights that cross are not read this way (S12b-K1, below).
- One driver's level and its colour can fade apart from each other, and a fade goes on after the step that started it. When a later step changes such a driver, or sets it a new lowest or highest level, what that step does at once counts, and the light is read on the way. A colour that steps up while the level fades down is two turns, not one. The same holds inside one transaction: when an earlier fade goes on through a command, the next command for that driver is a step of its own. A colour that shows at once with a new fade of the level is still one step (S12b-N2, below).
- A new lowest or highest level is a step of its own, also between the commands of one transaction. It moves a light that is outside it at once, and a fade that is under way goes on from there and still counts as the earlier fade.
- A transaction can take longer than a second to go out. What came just before it counts until it is over.
- An output on a fade to off stops at its lowest level and goes off at the end. The limit reads what it shows, so flashes of another output or of the other tape above it count. A light that is below a raised lowest level when it is sent to off goes up to that level first, and both ways count.
- Red is strong when it makes up 80% of the light's drive or more. In a light of several outputs it is read on the way whichever way they go, because a fade between two mixes that are not strong red can pass through one that is.
- A frame that goes twice counts when the second copy arrives, which is when the gear acts on it.
- In the room, and in a light made of several outputs, what a step does at once counts as well as its end, because another light or output may be fading the other way.
- A transaction that only switches off is never refused, and does not wait behind one that is held. A level of 0 can still light a tape first: with a fade it goes to the lowest level, which is up for a light that is below it, and it brings in a colour that waits. The governor sends OFF in its place when the light would go up first, when the waiting colour would pass the flash limit, or when the ceiling would refuse it. What is never refused only ever goes down. For a group the command goes as OFF for all of it, so one light below its lowest level means that the others go off at once and not with their fade.

Gear the scan could not read counts one turn for each change that reaches it, or as many as the gear beside it makes when that is more. So does gear the scan may have missed, for a group or a broadcast, until a scan settles it. When one of tape B's five outputs is unread, the five count as one unread light. A frame that fails on its way leaves the gear unread, and in every group if the frame could change its groups. The room is then added up twice, and either sum can refuse. One leaves unread gear out, because a light taken to be on, and not on, would hide what the others do. The other has it as modelled, because while one light fades up, each step down of another is a flash, and a sum without the fade does not show it. No query gives a driver's last active level, so going to it leaves the light not known until this session has set a level.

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
- Switching off can add to a flash already under way. In the room it can make a fourth, when two lights are switched off one after the other while a third fades up. It cannot go on, because a light has to come on again first, and that is counted.
- On the hasseb, where a frame goes out between its write and its report is not known. Turns are timed by the report, so seven turns noted over a second can have been up to about 0.15 s closer together on the tape.

## The light inside one colour change in 5C

In 5C a colour is up to five frames. The list above was approved with one colour change as one change, counted from its start to its end. Going from one white to the other at one level, the output that rises goes first, so the light doubles and comes back. That is a full flash, and the limit did not see it. Swapped as fast as the hasseb goes, the two whites made 3.5 to 4 flashes in the worst second. With frames sent faster it would be many more.

The owner decided on 2026-12-24 that it counts (`docs/SECURITY_FINDINGS.md` S12b-1), and the steps above are how. What it costs, measured against the code before it:

| What                                                  | Simulated bus                                                                                                                                               | At the hasseb's pace                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| C5, all of it                                         | Nothing: the same frames at the same times in all 624 cases                                                                                                 | Nothing                                                               |
| The ten effects in 5C, at every setting               | Nothing                                                                                                                                                     | Nothing                                                               |
| The level slider in 5C                                | Nothing                                                                                                                                                     | Nothing                                                               |
| Fades between colours in 5C, 0.5 s or longer each     | Nothing                                                                                                                                                     | Nothing                                                               |
| Colour sliders in 5C                                  | Less waiting than before. The hue taken all the way round in a second or less can still pause for up to 0.6 s, and settles up to 0.4 s after the hand stops | The whites taken from end to end can pause once, and end 0.04 s later |
| Jumps between two colours in a sequence, tape B alone | Refused by Check when less than 0.4 s apart                                                                                                                 | Nothing                                                               |
| The same with tape A changing too                     | Refused by Check when less than 0.35 to 0.45 s apart                                                                                                        | Nothing                                                               |
| Crossfades from colour to colour in a sequence        | Refused by Check at 0.33 s each, and some at 0.4 s. The light makes seven to nine turns in a second there                                                   | A run that asks for more than the bus takes can end about 1 s later   |
| Apply, on two looks in turn                           | Three a second wait 0.03 s at most. Four a second, or a fade of 0.2 to 0.4 s, can wait up to 0.5 s. A newer look for the same light replaces one that waits | Can wait 0.2 s at three a second                                      |
| A group scene with a fade under 0.7 s                 | Held when faster than three a second                                                                                                                        | Some are held from two and a half a second                            |

The colour sliders would have cost more. Moved fast, each step made a bright moment, and the limit held them for up to 0.8 s. ADR 0029 has how they are sent now. The limit is the same for them as for anything else.

**The dark moment too.** The owner was asked about the bright moment and not about a dark one. Counting the dark moment follows from that answer, and is not a decision of its own. A review of the first fix found that the same swap sent as a crossfade goes dark half way instead, and passed: 11 turns a second from a slider or a sequence, and 13 from group scenes with a 0.1 s fade. It is the same flash made another way, and it had been there since the limit was built. Reading the light on the way costs only changes that come faster than about two and a half a second, as the table has it. One driver's own colour fade is left as one change, as approved.

**Not between two lights.** That fix also read the room half way between the two tapes. As one tape fades up and the other down, the room is darker in between. Counting it held crossfades from one tape to the other in C5 too: plain levels that cross every 0.4 s or faster, and at 0.6 s a step where the colour changes as well. The owner had not been asked for that, and it slows an effect, so it is out again. The gap is as it was before S12b-1, and is the owner's to decide: S12b-K1. Measured with fades of 0.1 to 0.4 s, two tapes that cross can make six such flashes a second in the room on the simulated bus and four through the hasseb. Each tape by itself stays under the limit. A tape that goes off at the end of its fade while the other rises is the same gap: the room drops for a moment. The checker in the tests does read the room there, so long random runs meet it now and then (`docs/STATUS.md` has the seeds). It should be settled before frames are sent faster.

**Waiting, not losing.** A look applied in 5C that the limit holds used to be refused. The page now sends it when the limit lets it through. It goes on trying for up to two seconds from when it was first held, and most go within half a second. While tape B is in 5C a look for tape A does the same, because the changes to tape B now fill more of the room's three flashes. A run in 5C that is late waits up to a second for a step, where it waited half a second and then stopped. Neither happens in C5.

**What was asked for last wins.** A change can wait for the limit, or for its turn on tape B's five outputs. These rules keep that wait from holding anything else back, or from undoing it (`src/engine/asked.ts`). Most of them hold in C5 too, where a slider value or a scene could already wait:

- OFF goes to the bus at once, from a page, a switch, the console or a raw frame. It goes ahead of the looks and scenes that wait. It still goes after what the bus has been given and that stands: the change being sent, fade settings, colours by themselves, and changes to other lights. Through the hasseb that is up to 1.6 s behind a look with a fade. Colours by themselves add about 1 s each in C5. The longest seen, in random streams built to crowd the bus, was 5.2 s with two tapes and 6.9 s with four lights. Panic waits for one frame.
- What was asked for before an OFF and sets a level, and has not gone, is given up when the OFF reaches its light. It used to go later and light the tape again. A colour by itself is kept for when the light is on, as before.
- What waits gives way to a newer change to its own light that sets the same thing, a stop, or the app closing. A change to another light or a question to a driver does not end it. A refused request is taken back: a slider value that had given way to it still goes, unless something since has set the same thing. A scene or "All on" that waits is different. It leaves out a light that has something newer, and does not come back for it when the newer request is refused (S12b-S9). Counting only what has its answer was tried, and it let an older scene go over a newer look.
- A step up or down goes on from where the light is, and a scene with no level for a light leaves it. Neither ends the last value of a level slider, and nor does Stop for a run. There are two limits to that. A level that has not gone yet is given up when a dimmer held down has passed it: two UP or DOWN commands or more have come since, and the level would take the light back the other way. It would go out behind them, and the light would jump up as it is dimmed (S12b-T1). A level further on the same way still goes, and so does one behind steps of one level (S12b-U1). And a scene ends the last value of a colour slider, because the app cannot tell whether a scene from an earlier session holds a colour (S12b-T4).
- A change to several lights is settled light by light. A light that has had something newer is left out, and the change goes to the others by address. A driver whose groups were not read is left out of a group change sent that way, because it may not be in the group.
- A look or a scene sets the level and the colour, and gives way whole to a newer one of either. If a colour slider is moved in the moment that a scene waits, that light keeps its old level.
- A line of a script gives way only to OFF, so a control that a person moves does not end the script. A typed line for several lights ends for those switched off since it began. The next line of a script is a new request, and goes.
- OFF for one output of tape B counts as OFF for tape B, and a look that waits for it is given up.
- What is asked of tape B in 5C right after Panic and Resume is worked out once Panic's OFF has gone, so a colour does not light the tape again.
- A stop ends what waits in the app. What the bus has already been given still goes, one or two changes at most in ordinary use. Only OFF and Panic end that.
- A scene that waits does not keep tape B's turn while it does.

Through the hasseb a fade can have begun up to about 0.15 s before the limit has it. For one frame that moves several outputs, as a group scene does, the limit reads the light as far on as it can have got. Doing that for every frame was tried. It refused a run of red to blue fades of 0.7 s each, which makes no such flash, so it is not done.

C5 has a form of this that is still not counted: one driver's colour and level are two frames, and between them the light can dip or jump. It is one step, as approved. Sent fast enough it goes past three flashes, and is open below (S12b-N2).

## How it is tested

`tests/properties/rate.prop.test.ts` sends streams built to flash: up and down as fast as the bus goes, by short address, group, broadcast, scene and raw frame, with colours, one colour for another in 5C at once and with a fade, cut fades, several changes in one transaction, group changes and lost frames, on the simulator, on hardware and through a transport as slow and uneven as the hasseb. `tests/harness/checker.ts` measures the light the simulated drivers put out, after each output that a frame changes, and shares no code with the limit. With the limit loosened to four and a half flashes a second, four of the properties fail within three cases.

The same file holds the other half of the promise: with no fade running, a change that comes 170 ms or more after the one before is never held, and a stream of small moves goes at the speed of the bus. A colour in 5C can make two turns, so there the promise is 0.4 s.

## Consequences

- SPEC S3, BRIEF S3 and the project rules in `CLAUDE.md` change with this.
- `FADE_BEHAVIOUR_CONFIRMED`, the holding rules and the question about whether the operator can see the lights are gone.
- S9-P1, the disagreement between the old guard and its checker, goes with them.

## Open: a colour that jumps as its level fades, in C5

A scene, a typed line or a script of plain DALI commands can jump tape B's colour to the other side and start a fade of the level in one transaction (S12b-N2). The two sides differ in brightness, so the light jumps up and fades down, or the other way. The limit takes it as one change, as the approved list has it. Sent again and again with a fade of 0.1 to 0.3 s, and with tape A brighter, it made up to 13 turns a second on the simulated bus. Through the hasseb 5 of 60 streams built to do it made 8 turns, which is four flashes.

Counting it has a cost, and how much depends on how it is counted. With tape A at full, 124 C5 sequences that swap a white and a colour on tape B were tried. One way makes Check refuse two more of them: white at level 39 and blue at 135, 0.1 s a step, and white at 160 and green at 180, 0.2 s a step. Both make seven turns a second today. Another way refuses 16 more, and 15 of those are steps of 0.2 s that make no fourth flash. It is not counted, because the owner approved one driver's colour and level as one change and has not been asked about this. It should be settled together with S12b-K1, before frames are sent faster.

It needs no fade (S12b-T10). Going from a dim green at level 200 to a bright one at level 150 with the colour first, and back with the level first, the light jumps up and comes down each time. On the simulated bus that made 12 turns a second, which is six flashes of about 30 ms each, with nothing held. Through the hasseb it made three turns.

There is one more form, and it is rare (S12b-U3). Tape A is on a fade, with or without a new limit, and tape B gets a colour and its level in one transaction. The limit reads the room before the first command and after the last. A small jump of tape B in between, just over the 10% line, can be hidden by what tape A's fade does in that time. Five changes in the 240,000 judged, in streams built for it, went past three flashes that way, with eight turns in a second. Reading tape A along the way was tried. In 72,000 changes it held 35 that make no fourth flash, for 20 that do. It is left with the rest of S12b-N2.

## Open: scenes stored in an earlier session, on hardware

The scan reads the level of each scene and not its colour. On hardware in C5, two scenes with one level and two colours look the same to the limit until this session has stored them, so going from one to the other counts as no change (S12b-T9). No fade is needed. At the hasseb's pace, 36 recalls in turn, blue and then green, made four flashes in a second in 3 of 80 runs, and in 5 of 80 with several recalls in one transaction. On the bus's own pace it would be about 16 flashes a second.

Counting it was tried: a recall of a scene whose colour is not known counts as one turn, like any change to gear that is not known. Then none of the 80 runs went over. It held 324 of 2,880 recalls sent one straight after another, where 158 are held when the colours are known. With 170 ms or more from one recall to the next it held none. It is not in, because it holds some recalls that make no flash, and the owner has not been asked. It should be settled with S12b-K1 and S12b-N2.

## Open: more than three flashes, with a fade running

Long runs of random streams on hardware, and a review that built streams to do it, found three more ways past three flashes that are left. Each needs a fade under way. Random streams met them four times in 384,000. They are not accepted. They wait for the owner, and the property tests still fail on them.

- **The hasseb's timing (S12b-P5).** A report comes 121 to 173 ms after the write, and where in that time the frame goes out is not known. While one light fades, another that steps the other way as fast as the bus goes makes a dip at each step, and its size depends on that time. The limit takes one time, so it misses some. With every driver known, 23 runs of 60 in 5C went over three flashes, and the worst second had five and a half. With both tapes it was about one run in seven, and four flashes. Judging each step at the earliest and the latest time would close it. It would also refuse some steps that make no flash. Measuring when the hasseb sends would settle most of it. The same uncertainty is left in quick crossfades in 5C, by group scenes with a fade of 0.2 to 0.4 s recalled one straight after another, or by levels with such a fade: about one stream in 230 of those built to do it goes over. The app's own effects and sequences did not in any run.
- **Five outputs in 5C (S12b-P6).** Switching one output off as others fade adds a turn, and switching off is never refused. The list above says it can make a fourth flash. Switched off one by one, the five outputs made a fifth on DALI's own pace. A fade that was rising when it was judged can then be cut short by the next change, and end lower.
- **A frame that is lost on its way (S12b-P4, S12b-E1).** Its driver is not where the model has it until a scan. The second sum of the room does not help, because it adds up the wrong model. With a lost SET FADE TIME, half the runs at the hasseb's pace went over and nothing was refused. The failure stops every effect and shows the driver as not verified, so it takes a person who carries on without "Scan again". A rescan by itself was tried and taken out: it cut levels a person sent, and could lose count of a driver (S12b-F1, S12b-F2).
