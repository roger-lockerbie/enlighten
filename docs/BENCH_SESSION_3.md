# Stage 12b: the third bench session

This is the walk-through for the third session at the bench. It answers two questions:

1. Can DALI colour tape do simple effects well enough to replace some of the pixel tape?
2. Which light type gives the more pleasing colours: C5 or 5C?

It takes about two and a half hours, and each part can be stopped after any step. Tape B does most of the work. It is played in C5 first and in 5C after, with the same looks and effects and one setting changed in between.

Every console line here was tried on the simulator in both light types, and so was everything in the file you import. If something is refused at the bench, copy the refusal and go on. That is a finding, not a mistake of yours.

## Before you start

| Check                                                                                     | Why                                                                        |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Driver A's display shows C2 and address 00. Driver B: C5 and 01. Both at PWM frequency FA | Everything below starts from there                                         |
| The hasseb is plugged in, with its bus power on                                           | Three lit LEDs, one of them flashing                                       |
| You can reach the server's terminal, the 24 V supply and driver B's two buttons           | Ctrl-C turns the lights off. The supply is the stop that needs no software |
| Nobody at the bench is sensitive to flashing light, or they have been told                | The app no longer holds back anything slower than three flashes a second   |
| Tape B can be covered                                                                     | It comes on at full, and steady, each time its light type is changed       |

The three stops, at any time: the red **Panic** button, **Escape twice**, or **Ctrl-C** in the server's terminal.

## Part 1: how fast the hasseb can send (10 minutes)

Every frame waits for the hasseb's report today, which holds the bench to about 6 frames a second. DALI itself carries about 30. This part finds out whether frames can be sent without waiting, and how many are lost. It runs before the server starts, and it can be done on another day.

1. In a terminal at the repository, with the server stopped:

   ```bash
   git switch stage-12b-light-type
   ```

   ```bash
   server/.venv/bin/python -m tools.pace_bench --json ~/pace-bench-1.json
   ```

2. It works tape B between 1% and 8%, up in steps and down again, five times at different speeds. Nothing flashes. At the end it shows two ramps and asks which looked smoother.
3. If it says the hasseb has stopped answering, unplug its USB cable, plug it in again and carry on with part 2.

**Report:** the last line it prints, which gives the best speed and the losses, and the file.

This does not change the app yet. If the result is good, the app is changed to send this way, and a short session compares the two.

The file also says how long the frames that waited took. The flash limit was built on reports that come 121 to 173 ms after the write. If many come later than about 175 ms, it can hold a scene on tape B in 5C that makes no flash (S12b-T12), and that has to be looked at.

## Part 2: C5 (40 minutes)

**2a. Start.**

1. Build and start the server:

   ```bash
   pnpm build
   ```

   ```bash
   pnpm server
   ```

2. Open the address it prints in Chrome. Keep it out of any chat or note: it carries the session's token.
3. On **Settings**, export your workspace, so you can bring it back. Then import `docs/bench/session-3.json`. Its looks, sequences and effects take the place of yours.
4. Choose **Hardware** in the top bar and wait for **2/2 verified**. It takes about a minute.
5. On **Devices**, "Tape B's light type" should be set to C5 and say "Tape B's driver is in C5, at address 1." Set the PWM note to FA.

**2b. The ten effects.** Light both tapes from the console, then open each saved effect on the **Effects** page and run it for about a minute. The short ones can be run three times instead. Stop number 10 after about three minutes.

```console
tc 0 3000K 20%
tc 1 3000K 20%
```

Before number 4, and again before number 6, give tape B a colour:

```console
rgb 1 254 90 0
```

Before number 5, and again before number 7, go back to white with the first two lines. In 5C, run number 6 a second time from white as well: there the driver can tint its white. Before number 10:

```console
off all
```

Give each a mark from 1 to 5, and a word where something bothers you:

| Effect                     | C5: smooth | C5: keeps up | 5C: smooth | 5C: keeps up | Colour drifts on the way? |
| -------------------------- | ---------- | ------------ | ---------- | ------------ | ------------------------- |
| 1 Breathe                  |            |              |            |              |                           |
| 2 Swell and settle         |            |              |            |              |                           |
| 3 Colour temperature drift |            |              |            |              |                           |
| 4 Hue drift                |            |              |            |              |                           |
| 5 Warm shift               |            |              |            |              |                           |
| 6 Accent tint              |            |              |            |              |                           |
| 7 Two-tone (both tapes)    |            |              |            |              |                           |
| 8 Notification             |            |              |            |              |                           |
| 9 Presence (both tapes)    |            |              |            |              |                           |
| 10 Sunrise                 |            |              |            |              |                           |

**2c. The colour sequences.** These are closer to what pixel tape is used for. Run each on the **Sequences** page and mark it the same way. The page says how much of the bus each one needs. Where it says a change will be late, watch for that.

| Sequence                    | C5: smooth | C5: keeps up | 5C: smooth | 5C: keeps up | Colour drifts on the way? |
| --------------------------- | ---------- | ------------ | ---------- | ------------ | ------------------------- |
| Colour steps, one a second  |            |              |            |              |                           |
| Colour steps, two a second  |            |              |            |              |                           |
| Colour wheel, 2 s fades     |            |              |            |              |                           |
| Colour wheel, 8 s fades     |            |              |            |              |                           |
| Pastel tour                 |            |              |            |              |                           |
| Hand over, tape A to tape B |            |              |            |              |                           |

**2d. The pastels.** On the **Looks** page, preview the five pastels on tape B, one after another, then the plain colours. In C5 the driver cannot light white and colour together, so the app shows the nearest colour and says so. A photograph of each, with the phone's exposure locked, makes the comparison in part 5 fairer.

**2e. A slider.** On the **Playground**, with "Live" on, move tape B's level slider slowly up and down, then fast. Do the same with the hue in the colour field.

**2f. A look kept in the driver.** Last time a look written from the Looks page lost its colour on tape A. A possible cause was removed, and this checks it. One hand-over of a colour in five did not take last time, so once is not enough.

1. On **Looks**, choose A0 and write "Warm white" to slot 1. Choose A1 and write "Plain blue" to slot 1.
2. Light both tapes in another colour:

   ```console
   tc 0 5000K 20%
   tc 1 5000K 20%
   ```

3. Back on **Looks**, recall slot 1 on A0, then on A1. Tape A should turn warm and tape B blue.
4. Change the level of each a little on the **Playground**. The colours should stay.
5. Do steps 1 to 3 for A0 ten times in all, writing the look again each time. Count how many times tape A turned warm.

If any of them failed, start the server with `pnpm server --trace` and do five more, so there is a record of every frame. Part 9 of `docs/TEST_PLAN.md` has the same store by hand, which tells whether the app or the driver loses the colour.

**Report:** the marks, how the slider felt (does the tape follow, lag or step?), how many of the ten recalls kept their colour, and anything the app refused or held back.

## Part 3: change tape B to 5C (10 minutes)

This tries the app's own instructions, so follow what the page says rather than this list where they differ.

1. In the console:

   ```console
   off all
   ```

2. On **Devices**, set tape B's light type to **5C**. The app looks at the driver, says the two differ, and gives the button steps. Try the Playground now: it should not drive tape B.
3. Follow the steps at the driver. The tape comes on at full and the display shows FF. Set the address to 01.
4. Choose **Check again**. The app should say "Tape B's driver is in 5C, at addresses 1 to 5.", switch the tape off and write the safety profile to all five. That takes about a minute and a half.

**Report:** whether the steps matched what the buttons and the display did, word for word where they did not. Whether the tape went off by itself after Check again. How long it took to reach 2/2 verified.

## Part 4: the five outputs, below the app (15 minutes)

1. Stop the server with Ctrl-C, then:

   ```bash
   server/.venv/bin/python -m tools.bench_5c --json ~/bench-5c-1.json
   ```

2. It goes round the app, so Panic does not apply to it. Its stop is **Ctrl-C** in its own terminal. It keeps every output at 10% or less, with at least 2 seconds between changes, and puts back the scenes and the group it borrows.
3. It has five steps. Each says what it will do and what to watch for, waits for Enter, and asks what you saw. Answer `r` to see one again.

| Step                   | What it does                                                                           | The question                                                       |
| ---------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `outputs`              | Lights addresses 1 to 5 one at a time                                                  | Which colour is each? Which of the two whites is the warm one?     |
| `scene-or-levels`      | One colour to another and back, as five levels and then as one scene                   | Can you see the five levels ripple? Is the scene one clean change? |
| `scene-or-levels-fade` | The same with a 2 second fade                                                          | Is there still a difference?                                       |
| `long-fade`            | The first output to the third over 8 seconds: red to blue, if the order is as expected | Does the light dip half way?                                       |
| `long-fade-middle`     | The same, through a middle point                                                       | Is the dip gone? Can you see a join?                               |

4. Start the server again, open the new address, choose Hardware and wait for 2/2 verified.
5. If the first step gave an order other than red, green, blue, warm white, cool white, set the order on **Devices** under "What each address lights".
6. Check it in the console:

```console
rgb 1 254 0 0
level 1 20%
rgb 1 0 254 0
rgb 1 0 0 254
tc 1 2700K
tc 1 6000K
off 1
```

Expect red, green, blue, warm white, cool white, dark.

**Report:** the file, and whether the console lines gave the right colours.

## Part 5: 5C (35 minutes)

The same as part 2, with nothing changed but the light type.

1. The ten effects, with the same console lines before them. Fill in the 5C columns of the first table.
2. The six sequences. Fill in the 5C columns of the second table.
3. The five pastels on the Looks page. This time white and colour are lit together. Compare with your photographs from part 2.
4. On the **Playground**, choose "Colour and white" on tape B's panel and mix a pastel of your own with the warm and cool white sliders beside the colour field.
5. The level slider and the hue, as in 2e.
6. A change from one white to the other. The app sends the white that rises first, so for a moment both are lit and the tape is about twice as bright. In the console, wait at least 2 seconds between the lines:

   ```console
   tc 1 2700K 20%
   tc 1 5500K
   tc 1 2700K
   tc 1 5500K
   ```

   Can you see the bright moment? Is it worse than the change in C5? Each change is a full flash and the flash limit counts it, so a fast swap would be held to about three a second.

**Report:** the marks, which pastels please more and in which light type, and how the slider and the colour field felt next to C5.

## Part 6: PWM at 2 kHz in 5C (10 minutes)

1. In the console:

   ```console
   off all
   ```

2. Change driver B from FA to **F2** with its buttons, as in the last session. The address should stay at 01.
3. Set the PWM note on **Devices** to F2.
4. Run **Breathe**, **Colour wheel, 8 s fades** and **Pastel tour** again.
5. Look at the lowest levels:

```console
tc 1 3000K 5%
level 1 85
level 1 43
level 1 1
off 1
```

**Report:** any difference from FA in smoothness, colour, or how the lowest levels look. Any shimmer on a phone camera.

## Part 7: back to C5, and 2 kHz there (15 minutes)

1. On **Devices**, set tape B to **C5**, follow the steps, set the address to 01 and choose **Check again**. The app should drop addresses 2 to 5 and reach 2/2 verified.
2. Leave the frequency at F2 and run the same three as in part 6, then its console lines.
3. Put driver B back to **FA**, and set the note to match.

**Report:** whether the change back went as the page said, whether anything was left at addresses 2 to 5, and any difference at F2.

## Part 8: the two answers

In your own words, as short as you like:

1. Can this do simple effects well enough to replace some of the pixel tape? Which effects or sequences would you use in the house, and which not?
2. For colour in the house, C5 or 5C?

## Finish

```console
off all
```

Bring your own workspace back on **Settings** by importing the file from part 2a. Stop the server with Ctrl-C.

## What to send back

One message is fine, or one for each part as you go. Send the two tables, the two files from parts 1 and 4, and the two answers. Leave out the address the server prints and anything with a serial number.
