---
title: Tape B in C5 and 5C
order: 15
---

# Tape B in C5 and 5C

Tape B has red, green, blue, warm white and cool white. Its driver can be set to run them in two ways, called light types. In one, white and colour take turns. In the other they can be lit together, which is how a pastel is made. One setting in the app changes between them, and everything you have designed plays in both.

## The two light types

|                       | C5                                    | 5C                                                          |
| --------------------- | ------------------------------------- | ----------------------------------------------------------- |
| The driver is         | One colour light at address 1         | Five plain dimmers at addresses 1 to 5, one for each output |
| It lights             | Its whites or its colours, never both | Any of the five together                                    |
| It takes              | Colour commands                       | Levels only                                                 |
| In the app, tape B is | One light at address 1                | One light at address 1                                      |
| Good for              | Plain colours and whites              | White beside a colour                                       |

The last row but one is the point. In 5C the app works out the five levels for you, so you still have one panel, one look and one step in a sequence for tape B.

## Change it

Do this on the simulator first.

1. On the Devices page, find "Tape B's light type" at the top.
2. Choose 5C.
3. Wait for the top bar to say "2/2 verified" again.

![Tape B's light type on Devices: 1 C5 or 5C, 2 what an address lights, 3 a note of the PWM frequency](../img/tape-b-light-type.png)

Tape B is switched off first, and anything running is stopped. The simulated driver is then built again in the new light type, scanned, and given its safety profile. In the inventory its address now reads "A1 to A5", and "Driven by" says "5 plain dimmers, as one light".

The app is in C5 until you change it, and it remembers your choice.

A simulated driver of your own at address 2, 3, 4 or 5 is in the way, because 5C needs those addresses. The app then refuses the change and names the driver to remove. New simulated drivers are offered addresses from 6 for this reason.

## What changes, and what does not

| Stays as it is                                    | Starts again                                                    |
| ------------------------------------------------- | --------------------------------------------------------------- |
| Looks, sequences and effects in the library       | What the driver holds: its scene slots, its groups and its fade |
| Mounts in the visualiser, switch plates and names | The light, which is off                                         |
| Tape A                                            | The safety profile, which the app writes again to each address  |

Write your looks to tape B's slots again after a change. A switch plate that recalls a slot needs that too.

## Put white beside a colour

With tape B in 5C, open its panel on the Playground.

1. Set a level.
2. Under "Light by", choose "Colour and white".
3. Pick a colour, then raise "Warm white (W)" or "Cool white (A)" under the picker.

![Tape B's panel in 5C: 1 whites, or colour and white, 2 warm white, 3 cool white](../img/playground-colour-and-white.png)

W is the warm white and A is the cool white. DALI has a channel called amber, and the app uses it for tape B's second white.

The same from the console:

```console
level 1 10%
rgb 1 0 0 200 w 120
rgb 1 200 0 60 w 120
rgb 1 0 200 60 a 120
```

Each `rgb` line sets all five: a white you do not name is off. To see the levels a line comes to, use `explain`:

```console
explain rgb 1 0 0 200 w 120
```

"Whites" is still there, for a colour temperature with no colour beside it.

White and colour add up, so a pastel reaches the ceiling at a lower level than a plain colour does. When it does, the app lowers all five together, so the colour stays the same, and says "The mix is scaled down so that its outputs together stay under the ceiling".

## Keep it as a look

In the look editor, choose "Colour and white" as the kind of colour. It has the same picker and the same two white sliders, in either light type.

Write the look to a slot of tape B and the driver keeps it as five levels, one in each output. All five are read back, so in 5C the app knows the colour as well as the level, and nothing is marked "assumed". If something else stored another colour there at the same level, the slot is marked as a mismatch.

## What C5 makes of a mix

A look with white and colour together still plays in C5, but C5 cannot light both. It shows the nearest colour it can make from red, green and blue alone. The app counts the white as equal parts of the three, which is an estimate, and says so wherever the look appears: "it shows the nearest colour. This is approximate."

| The look has     | C5 shows                              | 5C shows   |
| ---------------- | ------------------------------------- | ---------- |
| Colour alone     | The colour                            | The colour |
| Whites alone     | The colour temperature the two make   | The whites |
| White and colour | The nearest colour, with no white lit | Both       |

The look itself is not altered. Go back to 5C and it is a pastel again.

> [!WARNING] Untried on hardware (HW-16)
> White beside a colour has not been lit on the real tape, and C5's nearest colour has not been compared with it. Which of the two looks better is for the bench to say.

## Tell the app what each address lights

In 5C, "What each address lights" gives a colour to each of A1 to A5. The app needs this to be right: with two of them the wrong way round, a look asks for red and gets green.

It starts as red, green, blue, warm white, cool white, the order printed on the driver. To check it, light one address at a time. A DALI command typed by name goes to the address it names and to nothing else:

```console
off all
dapc 1 120
off all
dapc 2 120
off all
```

Go on to 5. If an address lights another colour, choose that colour beside it. The address that had it takes the other one, so each colour is always used once. The change switches tape B off, and looks stored in its slots have to be written again.

> [!WARNING] Untried on hardware (HW-12)
> No manual says which address drives which output. The order the app starts with is an assumption until it has been checked on the driver.

## Note the PWM frequency

The driver has a second setting on its buttons, the frequency it switches the LEDs at: F1, F2, F4, F8 or FA, for 1, 2, 4, 8 or 16 kHz. DALI can neither read it nor set it. "PWM frequency on the driver's display" is a place to write down what the display shows, so that a result from the bench can be read later beside the setting it was made with. It changes nothing.

On the driver, hold both buttons until the light type shows, then press both again to reach the frequency. Up and down change it. On the bench a change of frequency kept the stored limits.

## What it costs in 5C

A colour in 5C is one frame for each output that changes, up to five. Through the hasseb that is about 0.8 s, and the outputs change one after another. A colour with its level in C5 takes a little longer to send, about 1 s, but there the tape changes once, when the last frame arrives. In 5C the app sends the outputs that get brighter first, so the light does not dip on the way. It goes up instead: from warm white to cool white at one level, the tape is about twice as bright for a moment. That is a full flash, and the flash limit counts it. With a short fade the two cross instead, and the tape is dark half way, which counts the same. Colours half a second or more apart are not held. Swapped about three times a second or faster, they are. A look you apply then waits and goes by itself, most often within half a second, unless you change that light again, switch it off or press Stop or Panic first. After two seconds the app gives up and says so.

A colour slider in 5C hardly waits for that. In the simulator its steps run into one another as the level slider's do, unless you have set a fade: then each colour takes the fade. The hue taken all the way round in a second or less can pause for up to 0.6 s, because the tape goes bright and dark on the way. The hasseb is too slow for that way of sending, so there the outputs change one at a time, and a long fast drag may show small dips.

| To help with this                  | The app                                                                                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Keeps the five outputs in group 15 | OFF, a fade time and the recall of a slot then reach all five with one command. Leave that group to the app           |
| Shows the cost of a plan           | Effects and Sequences say how long a change waits for the ones before it, and warn when the bus cannot carry them all |
| Fades long colour changes in two   | In a sequence or an effect, a fade between two colours that lasts 4 s or longer goes by way of the colour half way    |

The last one is there because each output fades by itself. Red going down and blue coming up are both dim in the middle, so a single fade from one to the other would pass through a dark patch.

> [!WARNING] Untried on hardware (HW-15)
> How a change of colour looks on the real tape in 5C has not been seen: whether the five outputs changing in turn shows as a shift of colour, and whether the point half way makes a long fade better.

> [!WARNING] Untried on hardware (HW-14)
> The real driver has not been asked to change five outputs with one command to a group, a slot recall included.

## On the real driver

The app cannot change the real driver's light type. DALI has no command for it, so it is done with the two buttons on the driver's case. What the app does is look at the driver, say whether it matches the setting, and leave tape B alone until it does.

It looks when it connects, when you choose "Scan again", when you change the setting, and when you choose "Check again". This takes 2 to 4 seconds. It changes no setting in the driver. If the two differ and tape B is lit, it is switched off.

A check that loses a reply, or that Panic stops, has no answer, and tape B stays left alone. A scan that is stopped does the same, and so does a lost reply that leaves the driver without its MAX LEVEL. The page then names the address, and tape B is switched off. Choose "Check again". After a panic, Resume does that for you.

When the two differ, a banner says "Tape B is left alone", and Devices says what was found and what to press. You can change the driver to match the app, or set the app to what the driver is in.

To change the driver:

1. Choose the light type you want in the app. Tape B is switched off.
2. On the driver, hold both buttons for about two seconds until the light type shows.
3. Press up or down until it shows the one you want, then leave the buttons alone until the display settles.
4. The driver resets. **The tape comes on at full**, and the display shows FF, which means it has no address.
5. Press one button once to show the address, set 01 with up or down, and leave the buttons alone again.
6. In the app, choose "Check again".

Be ready for step 4. The driver has forgotten its MAX LEVEL, so nothing holds the tape below full. If you want it dark before you set the address, choose "Check again" at that point as well: the app finds a driver with no address and sends it OFF.

After step 6 the app sends OFF to tape B, reads the driver and writes the safety profile to each address it has. Five addresses take a minute or more through the hasseb. You can light the tape before that is over, and it stays lit. When the top bar counts both drivers as verified, carry on.

Set the address to 01 for both light types. In 5C the driver takes that address and the four after it, so nothing else on the bus may be at 2 to 5.

> [!WARNING] Untried on hardware (HW-13)
> What the driver does was seen at the bench on 2026-12-23: a change of light type each way left it at full, with no address and with its stored limits gone. Whether it also forgets its scene slots and groups was not looked at. The app's part, from finding the difference to writing the profile again, has been run only against the fake bench.

## Rehearse it

`pnpm server:demo` runs the app against a fake hasseb and a fake bench. Connect with Hardware, choose 5C on the Devices page, and read what it says. Then type this in the server's terminal, which does what the buttons do, choosing "Check again" after each line:

```text
light-type 5C
address 1
```

## What to keep from this chapter

- One setting on Devices. Your looks, sequences and effects play in both light types.
- 5C lights white and colour together. C5 shows the nearest colour, and says so.
- After a change, write the slots again.
- On the real driver the change is made at its buttons, and the tape comes on at full.
