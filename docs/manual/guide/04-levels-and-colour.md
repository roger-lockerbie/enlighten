---
title: Levels and colour
order: 4
---

# Levels and colour

The Playground is where you try things by hand. Each driver has a panel with the controls it can take.

## A level

![A tunable white driver: 1 level, 2 power, 3 dim buttons, 4 colour temperature, 5 fade](../img/playground-level.png)

The level control (1) shows two numbers, and you can type either: output %, which is how much light as a share of full, and the arc level, 0 to 254, which is what DALI sends.

They are not in step, on purpose. DALI spaces its 254 levels so that each step looks about the same to the eye, which puts most of them at the dim end: arc level 127 is only 3% of full output, and 220 is about 40%. Thinking in % is natural. Seeing the arc level tells you what the driver was asked for.

The slider has two marks: the driver's minimum, below which it cannot dim, and the ceiling.

```console
level 0 30%
level 0 170
query 0 level
```

Under the control, a line says what was sent. If the value was clamped to the ceiling or refused, it says that too, with the reason.

## On, off and nudging

| Control              | Does                                      |
| -------------------- | ----------------------------------------- |
| Power (2)            | Off, and back to the level it had         |
| -1, +1               | One arc level, the smallest step there is |
| Dim down, Dim up (3) | Dims for as long as you hold it           |

Power coming back to the last level is the driver's doing, not the app's: the driver remembers.

## Live or Commit

At the top of the Playground:

| Mode   | Behaviour                      | Use it when                                                                                |
| ------ | ------------------------------ | ------------------------------------------------------------------------------------------ |
| Live   | A control sends as you move it | Exploring                                                                                  |
| Commit | Nothing is sent until Apply    | You want level and colour to arrive together, or to set things up before any light changes |

In Live mode the app sends the newest value as fast as the bus allows, in a way that makes the driver dim smoothly between values. It works the same on every driver, colour drivers and real ones included. Through the hasseb the bus takes about six frames a second, so a real tape follows a moving slider in coarser steps than the simulator does.

> [!WARNING] Untried on hardware (HW-08)
> The smooth dimming between values uses a DAPC sequence, the standard's way to follow a moving control. The DA5-L has not been seen to take one.

If you throw a slider up and down so fast that the light would flash more than three times in a second, the line under it says "Waiting", with the reason, and the newest value goes when it may.

## Colour temperature

Tape A is tunable white. Its colour control (4) is a colour temperature, shown in kelvin and in mirek.

|        | Warm | Cool |
| ------ | ---- | ---- |
| Kelvin | 2700 | 6500 |
| Mirek  | 370  | 154  |

Mirek is a million divided by kelvin. DALI works in mirek, and equal steps in mirek look more even than equal steps in kelvin, which is why both are shown. The slider stops at the driver's own limits.

```console
tc 0 2700K
tc 0 4000K 30%
```

The second line sets colour and level together.

## Colour

Tape B has red, green and blue, and two whites. In C5, the light type the app starts in, its driver lights the whites or the colours, never both, so its panel has a choice: "Whites" shows a colour temperature slider, as on tape A, and "Colours" shows a colour picker. The tape changes side when you send a colour of the other kind. In C5 that change is always a jump, whatever fade is set: the driver has no cross-fade between the two.

![Tape B's panel on its colours: 1 colour or raw channels, 2 hue, 3 whites or colours](../img/playground-colour.png)

| Control             | Does                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| Colour (1)          | Hue and saturation, in the picker or the sliders (2)                                                        |
| Whites, Colours (3) | Which side of the tape the panel drives                                                                     |
| White sliders       | For a driver with white channels. Tape B has none in C5. In 5C it has "Warm white (W)" and "Cool white (A)" |
| Raw channels        | Each channel as a number from 0 to 254                                                                      |

```console
level 1 20%
rgb 1 200 60 0
rgb 1 #204060
tc 1 3000K
```

`rgb` sets the colour and leaves the level alone, so put some light on first. The last line puts tape B back on its whites.

To light a white and a colour together, for a pastel, set tape B to 5C on the Devices page. The choice in the panel then reads "Whites" and "Colour and white". [Chapter 15](15-tape-b.md) shows how, and what C5 does with the same mix.

A screen cannot show LED colours at full saturation. The real tape will look more vivid than the picker.

The ceiling counts colour too. On the colours, the level times the sum of the channels is held to the ceiling, so three channels at full do not add up to three times the light. On the whites, the level alone is held. The app counts the colour it knows the tape is showing. On the simulator it always knows. On hardware it knows a colour it has set since it last scanned. Until it has set one, a tape lit by its colours counts as every channel full, and its level is held to about a third of the ceiling. Send the colour again and that ends. In 5C the ceiling counts the five outputs together, and lowers a mix as a whole so that its colour stays.

## Colour first, then level

A colour change on a colour driver has two parts: load the new colour, then bring it in. The app does this for you, and in an order that avoids a wrong-coloured flash: when the light is off or getting brighter the colour goes first, and when it is getting dimmer the level goes first.

To see the parts:

```console
explain tc 0 3000K 30%
```

## The bench preview

At the foot of the page, both tapes are drawn on one scale, with level and colour as the simulator has them.

![The bench preview: both tapes, with their level and colour](../img/bench-preview.png)

It is an estimate. Its use is to see at a glance that the right tape did the right thing.

## What to keep from this chapter

- Type a level as % or as an arc level. The two are not in step.
- Commit mode makes several changes arrive as one. In the console, `tc` with a level does the same.
- The line under a control tells you what was sent, not what was asked for.
