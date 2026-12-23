---
title: Looks, sequences and effects
order: 6
---

# Looks, sequences and effects

Three ways to keep a piece of lighting design. All are stored in this browser, travel in a workspace file, and reach the lights only through the governor.

|          | Is                                                            | Runs                                                   |
| -------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| Look     | A level, a colour and an optional fade, with a name           | When recalled, from a driver's own scene slot          |
| Sequence | A list of steps: a target, a level and colour, and a duration | Once, on the app's clock, using the driver's own fades |
| Effect   | A built-in pattern with settings                              | Once, or until stopped                                 |

## Looks

| Field  | Values                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------- |
| Name   | Up to 60 characters, unique                                                                                |
| Level  | Output % or arc level                                                                                      |
| Colour | Unchanged, a colour temperature, or "Colour and white": red, green, blue and the two whites, each 0 to 254 |
| Fade   | None, or one of the driver's fade values                                                                   |

A look is not tied to one driver, but a look with a colour fits only drivers that take that kind of colour: writing a "Colour and white" look to a colour temperature driver is refused. Tape B takes either kind, in both of its light types. The editor's "Take what a driver shows now" copies a driver's level and colour into the look. The slot map says, for each driver, which look is in which of its 16 scene slots.

| Action               | Does                                                                    | Sends                                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Write                | Stores the look's level and colour in the slot and reads the level back | The colour as a temporary colour, DTR0, SET SCENE, QUERY SCENE LEVEL. For tape B in 5C: DTR0, SET SCENE and QUERY SCENE LEVEL for each of its five outputs |
| Recall               | Goes to what the slot holds. A look with a fade sets it first           | SET FADE TIME if needed, then GO TO SCENE                                                                                                                  |
| Empty                | Takes the driver out of the scene                                       | REMOVE FROM SCENE                                                                                                                                          |
| Read the slots again | Reads all 16 levels                                                     | QUERY SCENE LEVEL, 16 times. For tape B in 5C, 16 times for each output                                                                                    |

| Slot state             | Means                                                                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Empty                  | The driver holds nothing in it                                                                                                                                    |
| Not read yet           | The slot has not been read since the app started                                                                                                                  |
| Holds arc n, read back | The driver's level, the level written and the look agree                                                                                                          |
| mismatch               | They do not: the look was edited since, or the driver was written from elsewhere. "The driver holds arc n, which no look here wrote" is the second case           |
| assumed                | Said of the colour. A stored colour cannot be read back, so the app takes it as written. Not said of tape B in 5C, whose colour is five levels that are read back |

"Recall on several drivers" sends one recall to every driver or to a group. Each driver goes to what its own slot holds, and a driver whose slot is empty does not change. While tape B is in 5C the groups offered stop at 14.

![The slots of a driver: 1 the state, 2 Write, 3 Recall](../img/looks-slots.png)

## Tape B in C5 and in 5C

One design plays in both light types. Tape B is one light at address 1 in each, and the app sends what the driver can take: colour commands in C5, and five levels in 5C. [The guide](../guide/15-tape-b.md) shows how to change between them.

| The design asks for  | In C5                                        | In 5C                         |
| -------------------- | -------------------------------------------- | ----------------------------- |
| A colour temperature | As asked                                     | As asked, from the two whites |
| Colour alone         | As asked                                     | As asked                      |
| Whites alone         | The colour temperature the two whites make   | As asked                      |
| White and colour     | The nearest colour, from red, green and blue | As asked, both lit            |

The nearest colour counts the white as equal parts of red, green and blue, which is an estimate. The app says when it does this, in the look editor, above a plan and in the reply to a command: "has white and colour together, which C5 cannot light at once: it shows the nearest colour. This is approximate." The design itself is not changed.

A mix whose outputs add up to more than the ceiling is lowered as a whole, so its colour stays. A pastel therefore reaches the ceiling at a lower level than a plain colour.

| In 5C                                                                               | What the app does                                                                                                                                           |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A change of colour                                                                  | Sends a level to each output that changes, up to five. The outputs that get brighter go first                                                               |
| Tape B off, a fade time, the same level on all five, the recall of a slot           | One command to group 15, which the app keeps for the five outputs. If the group does not read back, or another driver is in it, each output is sent its own |
| A step of a sequence or an effect that fades between two colours over 4 s or longer | Goes by way of the colour half way, in two fades. Each output fades by itself, so a single fade between two strong colours would pass through a dark middle |
| A look with its colour "Unchanged", written to a slot                               | Stores the colour tape B has at that moment, because a slot holds five levels and no colour                                                                 |

A change of light type resets the driver, so write the looks to tape B's slots again after one.

> [!WARNING] Untried on hardware (HW-14)
> One command to the group of five has not been tried on the real driver: neither the recall of a slot, nor a level, nor a fade time.

> [!WARNING] Untried on hardware (HW-15)
> How a change of colour looks in 5C on the real tape, with the outputs changing one after another, has not been seen. Nor has a long fade between colours, with the point half way or without it.

> [!WARNING] Untried on hardware (HW-16)
> White beside a colour has not been lit on the real tape, and C5's nearest colour has not been compared with it.

## Sequences

| Step field          | Values                                    |
| ------------------- | ----------------------------------------- |
| Target              | A driver, a group, or all                 |
| Level and colour    | As a look                                 |
| Minutes, Seconds    | How long the step takes                   |
| With the step above | Starts with the step before, not after it |

The planner turns each step into one driver fade where a fade fits the duration, and chains fades where none does: 25 minutes becomes 16 and 9. A step that changes nothing sends nothing, which is how a wait is made.

| Control                 | Does                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preview                 | Every change with its time, target, values and fade. "Every frame and its time" lists the frames. Above them are notes on the plan, the longest wait when changes queue for 0.2 s or more, and a warning when the plan needs more frames than the bus carries |
| Check                   | Runs the plan on a copy of the simulated bench with the governor's own code, and says what would be refused                                                                                                                                                   |
| Run, Stop               | Runs it. A plan the governor would refuse does not start                                                                                                                                                                                                      |
| Export CSV, Export JSON | One row for each change: time, address, command, values, fade                                                                                                                                                                                                 |

| Built in      | From               | To                  | Over       |
| ------------- | ------------------ | ------------------- | ---------- |
| Night fade-in | Off                | 20% at 2700 K       | 25 minutes |
| Wind down     | Where the light is | 10% at 2700 K       | 10 minutes |
| Night light   | Where the light is | 1% at 2700 K        | 1 minute   |
| Sunrise       | Off, at 2700 K     | 30% at about 4000 K | 30 minutes |

A run times itself on the app's clock and holds a screen wake lock. A long run depends on the browser keeping the page awake. If the page is suspended or the computer sleeps, the run stops keeping time, and the report at the end says so.

![A sequence's plan: 1 the summary, 2 every change, 3 Check, 4 Run](../img/sequence-plan.png)

## Effects

| Effect                   | Does                                                | Settings                                                                           | Repeats |
| ------------------------ | --------------------------------------------------- | ---------------------------------------------------------------------------------- | ------- |
| Breathe                  | The level rises and falls slowly around where it is | Depth 4 to 12 levels, period 8 to 16 s                                             | Yes     |
| Swell and settle         | A brief rise, then an ease back                     | Overshoot 5 to 10 levels, rise 0.7 to 2 s, settle 2 to 4 s                         | No      |
| Colour temperature drift | A slow wander between warmer and cooler             | Step 10 to 30 mirek, time between steps 20 to 60 s                                 | Yes     |
| Hue drift                | A slow wander in tint, kept pale                    | Amount 5 to 40 channel levels, time between steps 20 to 60 s                       | Yes     |
| Warm shift               | Dims to a level and warms as it goes                | Level 0.5 to 30%, time 2 to 60 s, warmest 1800 to 3000 K, curve linear or filament | No      |
| Accent tint              | White with a small colour offset                    | Strength 3 to 7 steps, hue 0 to 359 degrees, time 0.7 to 4 s                       | No      |
| Two-tone                 | Neighbouring drivers breathe in opposite phase      | Depth 4 to 12 levels, period 8 to 16 s                                             | Yes     |
| Notification             | One or two soft pulses                              | Pulses 1 or 2, depth 5 to 15 levels, rise 0.7 to 1 s, fall 1 to 3 s                | No      |
| Presence follow          | Each driver in turn brightens, then eases back      | Pace 1 to 5 s, boost 5 to 40 levels, rise 0.7 to 1.4 s, hold 1 to 10 s             | No      |
| Sunrise                  | A long rise from off, from warm to cooler           | Length 20 to 40 min, level 5 to 39%, colour temperature 3000 to 5000 K             | No      |

An effect moves around the level a light is at, so a light that is off is turned away with the reason. Sunrise is the reverse: it starts from off, and a light that is on is turned away.

| Effect                               | Needs                                                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Colour temperature drift, Warm shift | A driver that takes a colour temperature                                                                                                                                        |
| Hue drift, Accent tint               | RGBWAF channels. Tape B must be showing "Colour and white" ("Colours" in C5), not a colour temperature. In 5C a white set there stays as it is, and the tint is added beside it |
| Two-tone                             | An even number of drivers                                                                                                                                                       |

The ranges are narrow to keep the effects calm. They are the research's starting points, to be tuned by eye on the real tapes. Every setting the sliders offer is far slower than the flash limit.

| Control                           | Does                                                                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drivers, in the order chosen      | Which drivers, and their order for effects that pass from one to the next                                                                                                                       |
| Bus cost                          | The share of the bus the effect uses, and frames a second for each driver. It is worked out at the pace of DALI itself on the simulator, and at the hasseb's measured pace on Hardware and Both |
| Preview, Check, Run, Stop, Export | As for a sequence. A repeating effect shows and exports one period                                                                                                                              |
| Save these settings               | Keeps the effect and its settings under a name                                                                                                                                                  |

![An effect: 1 the effect, 2 a setting, 3 the bus cost, 4 Check](../img/effect-breathe.png)

## On hardware

Looks, sequences and effects run on Hardware and Both as they do on the simulator, with the drivers' own fades, on colour drivers and on several drivers together. Nothing is checked ahead there: the governor judges each change as it is sent. A change it still refuses after half a second ends the run, with the reason.

The hasseb carries about six frames a second, about a fifth of what DALI does, so steps that send many frames at the same moment arrive one after another. On Hardware and Both the bus cost and the longest wait are worked out at that pace.

> [!WARNING] Untried on hardware (HW-10)
> The ten effects have not been run on the real tapes, in C5 or in 5C.
