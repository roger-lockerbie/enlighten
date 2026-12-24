---
title: Effects
order: 8
---

# Effects

An effect is a built-in pattern: a slow breath in the level, a drift in colour temperature, a soft pulse as a notification. There are ten. Each has a few settings, and each is shaped to be calm.

## Try one

An effect moves around the level a light is at, so put some light on first.

```console
level 0 150
level 1 150
```

Then, on the Effects page, choose "Breathe".

![An effect: 1 the effect, 2 a setting, 3 the bus cost, 4 Check](../img/effect-breathe.png)

| Part         | Says                                                                      |
| ------------ | ------------------------------------------------------------------------- |
| Settings (2) | For Breathe: how many levels up and down, and how long one breath takes   |
| Drivers      | Which drivers take part, and in what order                                |
| Bus cost (3) | The share of the bus the effect uses, and frames a second for each driver |
| Preview      | Every change in one period                                                |

"Check" (4) tries it on a copy of the simulated bench. "Run" starts it. Breathe repeats until you choose Stop.

## Why the sliders are narrow

The settings do not go far: a breath is 4 to 12 levels deep and takes 8 to 16 seconds. That is a choice of design. The effects were chosen to be the calm kind, slow, shallow and mostly made of driver fades, and the ranges are the research's starting points, to be tuned by eye on the real tapes.

They are not there because of the flash limit. It stops only strobing, more than three full flashes in a second, and these are far slower.

## The ten

| Effect                   | Good for                                                      |
| ------------------------ | ------------------------------------------------------------- |
| Breathe                  | A room that feels alive without drawing the eye               |
| Swell and settle         | Arriving: a brief rise, then ease back                        |
| Colour temperature drift | Tunable white that wanders a little through an evening        |
| Hue drift                | The same, in tint, on an RGB tape                             |
| Warm shift               | Dimming that warms as it goes, as a filament lamp does        |
| Accent tint              | White with a small colour offset                              |
| Two-tone                 | Two tapes breathing in opposite phase, so the room stays even |
| Notification             | One or two soft pulses                                        |
| Presence follow          | Tapes brightening in turn ahead of someone walking past       |
| Sunrise                  | A long rise from off, warm to cooler                          |

[Looks, sequences and effects](../reference/design.md#effects) has every setting and its range.

## Effects need the right driver

Colour temperature drift and warm shift need a driver that takes a colour temperature. Hue drift and accent tint need colour channels, and on tape B they need its colours lit, not its whites. In 5C there is a way to have both: under "Colour and white", raise only the white sliders. The tint is then added beside the white, which stays as it was. Two-tone needs an even number of drivers, and presence follow wants several, which is a good reason to [add a simulated one](03-simulated-drivers.md). Sunrise starts from off, and turns away a light that is on. When an effect cannot run, the page says why in place of the cost.

## On the real tapes

All ten run on Hardware and Both, on colour drivers and on several drivers together, by the same rules as on the simulator. They run on tape B in C5 and in 5C. Nothing is checked ahead there: the governor judges each change as it is sent.

> [!WARNING] Untried on hardware (HW-10)
> None of the ten has been run on the real tapes. The driver's fades they are made of were measured on 2026-12-23. What to watch for is whether the changes come in step, since the hasseb sends about six frames a second, and whether each effect looks as calm as it does here, in C5 and in 5C.

## The bus cost

DALI is slow: about 30 frames a second at most, shared by everything on the bus. An effect that uses a few percent leaves room for switches and other commands. The cost is shown so that you can see when an effect on many drivers would crowd the bus.

The line says which pace it was worked out for. On the simulator that is the pace of DALI itself. On Hardware and Both it is the pace the hasseb was measured at, about six frames a second, so the same effect shows about five times the share. Above 100% the changes run late, and the page says so. When it is lower but changes still queue, the preview gives the longest wait.

## Keep one

"Save these settings" keeps an effect and its settings under a name. A saved effect can be started from a switch plate.

## What to keep from this chapter

- Put light on first. An effect moves around where the light is.
- The ranges are narrow to keep the effects calm, not because a rule needs it.
- Watch the bus cost when an effect goes to many drivers.
