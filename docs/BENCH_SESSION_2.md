# Stage 12: the second bench session

This is the walk-through for the second session at the bench. It takes about two hours. Each part says what to do, what to expect and what to report. The parts are in order, and each can be stopped after any step.

The first session found how the drivers behave and led to a set of fixes. None of those fixes has met the real hardware. This session tries them, and answers the questions the first one left.

Every command line in parts 1 to 7 was rehearsed against a stand-in for the hasseb, so none should be refused. If one is, stop that part, copy the refusal and go on to the next part. A refusal is a finding, not a mistake of yours.

## What this session does not cover

- **The rest of the fade and timing checks.** Part 9 measures the main fades with a script. The others in the test plan's part 8 (dim up and down, fade time 1, lost replies, a driver powered late) wait for a third session.
- **Light measurements** with a lux meter (part 6), the 30 minute hidden-tab check, RESET and IDENTIFY DEVICE.

## Before you start

| Check                                                                      | Why                                                                                        |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Driver A's display shows light type C2 and address 00. Driver B: C5 and 01 | Everything below assumes it                                                                |
| The hasseb is plugged in, with its bus power on                            | Three lit LEDs, one of them flashing, as last time                                         |
| You can reach the server's terminal, the bus power and the 24 V supply     | Ctrl-C in the terminal turns the lights off. The supply is the stop that needs no software |
| The room can be made dim for part 3                                        | Part 3 compares very low levels by eye                                                     |

The three stops, at any time: the red **Panic** button, **Escape twice**, or **Ctrl-C** in the server's terminal.

## Part 0: start (5 minutes)

1. In a terminal at the repository: `git switch stage-12-hardware-day`, then `pnpm build`, then `pnpm server`.
2. The server prints an address. Open it in Chrome. Keep the address out of any chat or note: it carries the session's token.
3. Choose **Hardware** in the top bar. Answer the question about whether you can see the lights.
4. Wait for the top bar to show **2/2 verified**.
5. Open the console with Ctrl-`.

Leave about three seconds between console lines. The rate guard holds a line that comes sooner and says "waiting".

**Report:** whether both tapes stayed dark through the connection, and whether 2/2 verified came up without help.

## Part 1: a lost bus no longer changes the colour (10 minutes)

Last time, pulling the bus power sent tape A to its warmest white. The safety profile now stores "no change" as the failure colour on both drivers. This checks that it holds, on each tape and on each side of tape B.

**1a. Tape A.**

```console
tc 0 6000K 10%
```

Pull the hasseb's bus power for about two seconds and put it back. Watch the tape throughout. The app may show a fault while the bus is down. When it has recovered:

```console
query 0 tc
query 0 level
off 0
```

Expect: the tape stays cool white at the same brightness, and the queries read 167 mirek and level 170.

**1b. Tape B on its whites.** The same, with `tc 1 6000K 10%`, `query 1 tc`, `query 1 level` and `off 1`.

**1c. Tape B on its colours.** This one is new, and nobody knows the answer.

```console
tc 1 4000K 10%
rgb 1 254 0 0
```

The tape should be red. Pull the bus power for two seconds and put it back. Then:

```console
query-colour-status 1
query 1 level
off 1
```

**Report:** the console output for all three. For 1c: did the tape stay red, change to white, or go dark, and did that happen when the bus dropped or when it came back?

## Part 2: tape B both ways, and which white is which (10 minutes)

Last time `rgb 1` was refused. It should now work, and the driver's two limits (2500 K and 6250 K) should each light one white alone.

```console
tc 1 2500K 10%
rgb 1 254 0 0
rgb 1 0 254 0
rgb 1 0 0 254
tc 1 6250K
query-colour-status 1
off 1
```

Expect, in order: warm white only, red, green, blue, cool white only, "colour status 32", dark.

Then tape A:

```console
tc 0 2500K 10%
tc 0 6250K
off 0
```

Then open the **Playground**. Tape B's panel has a new choice, "Light by", with **Whites** and **Colours**. With the fade at "No fade", choose Colours, set a colour and a low level, then choose Whites and set a colour temperature.

**Report:**

- The console output.
- At 2500 K, is only the warm white lit, with the cool one fully dark? At 6250 K, the other way round? On each tape. If the cool one lights at 2500 K, the whites are wired or labelled the other way round, and that is worth knowing.
- Whether the Playground's Whites and Colours choice did what it says.

## Part 3: how low the drivers go (10 minutes)

This is the question behind finding S12-E10. The manual says the DA5-L dims from 1% to 100%. The drivers report that they go down to level 1, which is 0.1%. This part finds out which is true of the light itself. Dim the room first.

The levels here are DALI arc levels, not percentages: 85 is 1% of full output, 43 is 0.3% and 1 is 0.1%.

**3a. Tape A.**

```console
tc 0 4000K 10%
level 0 85
level 0 43
level 0 1
query 0 level
level 0 85
off 0
```

**3b. Tape B on its whites.** The same lines with `1` in place of `0` as the address.

**3c. Tape B on red.**

```console
tc 1 4000K 10%
rgb 1 254 0 0
level 1 85
level 1 43
level 1 1
off 1
```

**Report**, for each tape:

- Is the tape still lit at level 1?
- Going from 85 to 43 to 1, did it get dimmer at each step, or look the same at all three?
- Going back up from 1 to 85 (the sixth line of 3a), did it get brighter?
- Any flicker, shimmer or uneven LEDs at the lowest level.
- What `query 0 level` said.

**3d. The same at a lower PWM frequency (optional, 10 minutes more).** PWM frequency is how fast the driver switches its outputs. Both drivers should be at FA (16 kHz). Skydance says of a sister driver that a higher frequency gives a lower output current, so a tape that will not light at the bottom at FA may light at F2 (2 kHz). Do this if a tape was dark or uneven at level 1 or 43, or if you want the comparison anyway.

1. Note what PWM setting driver A shows now.
2. Type `off 0`, then change driver A to F2 with its buttons: hold both for about two seconds (the display shows the light type, C2), press both again (it shows the frequency, FA), press up or down until it shows F2, then leave it alone until the display goes back to the address. Note whether the tape does anything when the setting changes.
3. Type `query 0 max`. If it says 254, the change put the driver back to its factory settings: stop the server, start it again and wait for 2/2 verified before going on.
4. Run the lines of 3a again.
5. Put driver A back to FA, and check `query 0 max` once more.

Report the same five things as above for F2, and whether the light looked any different at 10% between the two settings.

What the answer decides: if the three levels look different, the drivers do reach 0.1%, and the simulator's lowest level changes from 85 to 1. If they look the same, the driver holds its output at 1% whatever level it reports, and the simulator keeps 1% as its lowest output.

## Part 4: colour values that mean "no change" (10 minutes)

DALI has a value that means "leave this as it is". The question is whether sending it can flip tape B between its whites and its colours. The simulator assumes it cannot.

On the **Scripts** page make a new script, paste this in, save it and run it. It stops at each `pause` and waits for Enter in the console.

```console
# Bench session 2: "no change" colour values on driver B. Tape B only, at 10%.

tc 1 4000K 10%
rgb 1 254 0 0
pause "1. Red only?"

dtr0 255
dtr1 255
set-temporary-colour-temperature 1
activate 1
query-colour-status 1
pause "2. Still red? Or did the whites come on?"

tc 1 4000K
pause "3. White only, neutral?"

dtr0 255
dtr1 255
dtr2 255
set-temporary-rgb-dim-level 1
activate 1
query-colour-status 1
pause "4. Still white? Or did it go dark, or to a colour?"

dtr0 254
dtr1 255
dtr2 255
set-temporary-waf-dim-level 1
activate 1
query-colour-status 1
pause "5. Still white?"

off 1
```

Expect, if the simulator is right: 128 at question 2, and 32 at questions 4 and 5, with the light unchanged each time.

**Report:** your answer to each of the five questions, and the console output.

## Part 5: what a scene keeps (10 minutes)

A driver can store a level in a scene slot and return to it later. The question is what happens to the colour.

**5a. From the console.**

```console
tc 0 2700K 10%
scene 0 store 3
tc 0 6000K
scene 0 recall 3
query 0 tc
query 0 level
scene 0 remove 3
off 0
```

**5b. From the Looks page.** This one could not be rehearsed, so a refusal here is more likely than elsewhere.

1. On the Looks page choose "New look". Name it "Bench warm", set 10% and a colour temperature of 2700 K, and save.
2. Under "Slots" choose driver A0. In the row of slot 4 choose "Bench warm" and "Write".
3. In the console: `tc 0 6000K 10%`.
4. Back on the Looks page, "Recall" on slot 4.
5. In the console: `query 0 tc`, then `off 0`.

**Report:** after each recall, did the tape go back to warm white, or stay cool? The console output, and the wording of anything refused.

## Part 6: the two stored-setting checks (10 minutes)

Two steps of the app's hardware check were left last time, because they need the `expert` unlock.

1. In the console type `unlock expert`. It asks you to confirm at a `confirm>` prompt: type `expert`.
2. On the **Devices** page, in the "Hardware check" section, run **"Whether colour temperature limits can be stored"**. It asks before it sends. It stores one limit a step away, reads it back and puts the original back.
3. Run **"STORE GEAR FEATURES/STATUS and read back"** the same way.
4. Choose "Show results", then "Save as a file".
5. In the console type `lock expert`.

Leave "The gap between the two frames of a send-twice command" as not run. It needs an oscilloscope.

**Report:** the saved file, or its text pasted. The first step matters for the design: if the driver accepts a new limit, the app can store tape A's real whites (2700 K and 6500 K) in it, and a request for 3000 K will then give 3000 K.

## Part 7: Both mode (10 minutes)

In Both, the simulator follows every frame and predicts each answer. Where the real driver differs, the difference is logged. Now that the simulated bench matches what was measured, the log should be short.

1. Choose **Both** in the top bar and wait for 2/2 verified.
2. In the console:

```console
tc 0 2700K 10%
tc 0 6000K
level 0 85
off 0
rgb 1 254 0 0
level 1 10%
tc 1 4000K
off 1
```

3. Open the **Bus monitor** page and choose "Divergence log".

**Report:** how many entries the log has, and the entries themselves (a screenshot or pasted text). Each one is a place where the simulator is still wrong about the driver.

Then choose **Hardware** again for part 8.

## Part 8: the stops (5 minutes)

```console
tc 0 3000K 10%
```

Press the **Panic** button. Clear the latch as the app asks. Light the tape again with the same line and press **Escape twice**.

**Report:** whether each put the tape out at once. If your phone has slow-motion video, one clip of the key press and the tape together would give a real figure for the delay. That is optional.

## Part 9: fades (25 minutes)

On hardware the app refuses a fade on these drivers until their fade behaviour has been measured. So the fades that measure it cannot go through the app. `tools/fade_bench.py` sends them directly to the hasseb.

It goes round the app, so the governor, the rate guard and Panic do not apply to it. Its stop is **Ctrl-C** in its own terminal, pressed once: it switches both tapes off and takes a few seconds to set the fades back. Its own limits: one slow change at a time, at least 2 seconds between any two changes of light, and no level above 10%. Nothing in it flashes.

1. In the app's console: `off all`.
2. Stop the server with Ctrl-C in its terminal. **Note what the terminal prints as it exits.** Last time it crashed with a "segmentation fault" after the lights were off. It should now exit cleanly.
3. Run the script, with a new file name outside the repository, for example on your desktop. The script refuses a file that already exists, so an earlier run is never overwritten:

   ```console
   server/.venv/bin/python -m tools.fade_bench --json <a file outside the repository>
   ```

4. It has 12 steps. Each one says what it will do and what to watch for, and waits for Enter. Type `s` and Enter to skip a step, or `q` and Enter to stop.
5. In each step the tape first comes on as a plain step: the script prints "Set up: this is the starting light". About two seconds later it prints ">>> NOW", and the change that follows is the one to watch. At the end it prints "Finished. Switching off".
6. After each step it prints what the driver answered and asks "What did you see?". Type a few words and press Enter. Your words go into the file beside the driver's answers, and the file is saved after every step.

| Step                 | Tape | What it does                                                   |
| -------------------- | ---- | -------------------------------------------------------------- |
| `level-up`           | A    | Fades from dim to 10% over 4 seconds                           |
| `from-off`           | A    | From dark, asked for 10% with a 4 second fade                  |
| `to-off`             | A    | From 10%, asked for level 0 with a 4 second fade               |
| `new-level-mid-fade` | A    | Starts a fade up, and 2 seconds in is asked to fade back down  |
| `off-mid-fade`       | A    | Starts a fade up, and 2 seconds in is switched off             |
| `tc-step`            | A    | Warmest white to coolest with no fade                          |
| `tc-fade`            | A    | Warmest white to coolest over 4 seconds                        |
| `tc-fade-long`       | A    | The same over 16 seconds, so the colour can be read part way   |
| `rgb-fade`           | B    | Red to blue over 16 seconds                                    |
| `whites-to-colour`   | B    | Neutral white to red with a 4 second fade set                  |
| `colour-to-whites`   | B    | Red to cool white with a 4 second fade set                     |
| `settings-read-back` | A    | With the tape off, writes each fade setting 20 times. No light |

What matters most is what you see, because the driver can only be asked about its level three times a second: whether each change is a smooth fade or a jump, about how long it takes, and for the two steps between white and colour, whether white and colour are ever lit together.

To run one step again: add `--step` and its name, for example `--step tc-fade`, and give a second file name.

**Report:** the file. If the script stops by itself it says why, switches the tapes off and sets the fades back. Tell me the line it printed.

Leave the server stopped for part 10.

## Part 10: the 5C trial (15 minutes)

5C is a sixth light type in the newer manual. In it the driver takes five DALI addresses, one for each output. It is the only type that could light white and colour together. This trial finds out whether your units have it, and what switching does to the driver's settings. It only reads.

Changing the light type may put the driver back to its factory settings, and as shipped these drivers come on at full output. So tape B may come on at full when the type changes, and stay on until the 24 V supply is switched off or the app is connected again. That is a steady light, and no harm: cover the tape if you would rather not look at it.

1. On driver B, hold both buttons for two seconds to enter the light type setting, and step through the types as the Skydance manual describes. **If 5C is not among them, that is the answer: leave the type at C5 and go to step 5.**
2. If 5C is there, choose it. Note what the display shows, what address or addresses it shows, and what tape B does.
3. Read the driver, again with a file name outside the repository:

   ```console
   server/.venv/bin/python -m tools.read_as_shipped --json <a file outside the repository>
   ```

   It sends queries only and hides serial numbers.

4. Switch driver B back to C5 and set its address back to 01. Run the same line again with a second file name.
5. Start the server again with `pnpm server`, open the new address, choose Hardware and wait for 2/2 verified. The app writes its safety profile to the driver again. Then check tape B is as it was:

   ```console
   tc 1 4000K 10%
   off 1
   ```

**Report:** whether 5C was offered, what the display showed, what tape B did at each change of type, and both files.

This trial does not mix a colour in 5C. In that type the driver is five separate one-colour lights, with no colour temperature or colour commands, so a colour is five levels sent one after another, about a sixth of a second apart on this hasseb. Whether that shows as a colour shift during a change, and whether storing the mix as a scene on all five addresses removes it, is a test for the 5C stage if the units offer 5C. The app and the bench scripts only talk to addresses 0 and 1 today.

## Part 11: finish

```console
off all
```

Stop the server with Ctrl-C and note again what the terminal prints.

## What to send back

One message with the reports is fine, or one for each part as you go. Console output can be pasted whole. The address the server prints, and anything with a serial number, should stay out of it.
