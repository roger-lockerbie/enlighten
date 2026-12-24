---
title: Fades
order: 5
---

# Fades

A fade is what makes a change of light feel like lighting and not like a switch. In DALI the driver does the fading: the app says "go to this level", and the driver takes the time it has been told to take. That matters, because a fade the driver runs is smooth and needs nothing from the computer while it runs.

## The fade belongs to the driver

Each driver stores one fade setting, and uses it for every level it is sent until the setting is changed. A fade is not part of a level command.

![A fade in progress: 1 the fade picker, 2 which setting the driver will use, and why](../img/playground-fade.png)

Choose a fade in a driver's panel (1), then change the level. The tape moves over that time, and the bench preview says "fading".

![The bench preview while tape A fades](../img/bench-preview-fading.png)

```console
fade 0 2s
level 0 30%
fade 0
```

`fade 0` with no value shows what the driver holds.

## The times a driver has

A driver cannot fade over any time you like. It has two sets of values.

| Set                | Values                                                                  | Notes                                         |
| ------------------ | ----------------------------------------------------------------------- | --------------------------------------------- |
| Fade time          | 15 steps from 0.7 s to 90.5 s, each about 1.4 times the last            | The original DALI fades                       |
| Extended fade time | 0.1 to 1.6 s in tenths, 1 to 16 s, 10 to 160 s in tens, 1 to 16 minutes | Newer, and used only while the fade time is 0 |

The picker lists both, and the line under it (2) says which the driver will use and why. Ask for a time it does not have and the app picks the nearest and says which it set. 25 seconds is not one of them, and comes back as fade time 11, 22.6 seconds:

```console
fade 0 25s
```

There are gaps. Above 160 seconds the steps are whole minutes, so nothing lies between 160 seconds and 3 minutes. A sequence that needs 25 minutes is made of two fades, 16 and 9, which is [the planner's](07-sequences.md) job.

## What fades and what does not

| Command                                         | Fades                                |
| ----------------------------------------------- | ------------------------------------ |
| A level, a scene recall, back to the last level | Over the fade time                   |
| Dim up and dim down, held                       | At the fade rate, a separate setting |
| Off, and a nudge of one step                    | Never. They are instant              |

Dim up, Dim down or a nudge during a fade stops the fade where it is.

Off is always instant. To fade to off, send a level of 0 with a fade set:

```console
fade 0 4s
level 0 0
```

## Fades and the flash limit

You do not need a fade to get a change through. The app holds nothing back but flashing: more than three full flashes in any one second, on one light or in the room. A flash is a change up and a change down again, each by a tenth of the light or more. A jump from dark to the ceiling is half a flash, so it goes at once, and so does the next one. One kind of change is a whole flash by itself: a colour on tape B in 5C that is brighter, or darker, on its way than at either end ([chapter 15](15-tape-b.md#what-it-costs-in-5c)).

Fades run on every driver, on hardware as on the simulator, and any number of them at the same time. A fade that a new level cuts short counts for the part that ran.

If you do reach the limit, by switching a tape on and off as fast as the bus goes, the app says "waiting" with the reason and sends the change within about a second.

## Fades between colours

On tape A, and on tape B in C5, one driver fades from one colour to the other. In 5C tape B is five dimmers, and each fades its own output. White and colour can then cross over in a fade, which C5 cannot do. The cost is in the middle of the way: with red going down as blue comes up, both are dim half way.

For that reason a sequence or an effect that fades tape B between two colours in 5C, over 4 seconds or longer, goes by way of the colour half way. You see it in the preview as two changes for one step. A fade you set by hand on the Playground is a single fade.

> [!WARNING] Untried on hardware (HW-15)
> No colour fade in 5C has been seen on the real tape, with the point half way or without it.

## Why long fades are worth having

A driver can fade for 16 minutes by itself. A night-time rise, a slow wind-down in the evening, a sunrise: each can be one or two commands, after which the driver does the work. If the computer sleeps or the browser tab is suspended mid-fade, the light keeps moving.

> [!WARNING] Untried on hardware (HW-08)
> The DA5-L's fades were measured on 2026-12-23 with a script that goes round the app. A level fade and a colour temperature fade take the time set (4 and 16 seconds were tried). A fade up from off starts with a visible first step, and a fade down to off is steppy as it ends. A new level during a fade turns it round and takes a fresh fade time. OFF during a fade is dark at once. In C5 a change between tape B's whites and its colours is always a jump, whatever fade is set. The other fade times, and DAPC sequences, have not been tried. The app sends every one of them to a real driver when you ask.

## What to keep from this chapter

- The driver fades, not the app. Set the fade, then send the level.
- A driver has a fixed set of times. The app picks the nearest and says which.
- A fade is there for how the light feels. The flash limit does not ask for one.
