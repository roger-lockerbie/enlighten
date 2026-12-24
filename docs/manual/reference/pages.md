---
title: Pages
order: 3
---

# Pages

Each page of the app, with what its controls do. Keys are in [Keys](../generated/keys.md).

## Top bar

![The top bar: 1 target, 2 ceiling, 3 verified drivers, 4 unlocks, 5 Panic](../img/topbar.png)

| Control                   | Does                                                                                                     |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| Simulator, Hardware, Both | The output target. Changing it stops scripts, sequences and effects first, and sends no level of its own |
| Connection                | "Server: not running" unless the page came from the hardware server                                      |
| Ceiling                   | Opens the ceiling dialog. Shows output % and arc level                                                   |
| n/n verified              | Drivers whose safety profile read back, out of drivers found                                             |
| Bus                       | Share of the last second the bus was busy, as of the last change                                         |
| Unlocks                   | Which unlocks are on. "Lock all" appears when any is                                                     |
| Panic                     | Stops everything and sends every light OFF                                                               |

A banner under the bar carries what needs attention: the panic latch with Resume, a lost connection with Reconnect, tape B left alone because its driver is not in the light type the app is set to, a driver that is not verified, a stored ceiling offered back, and how to start the server.

## Playground

Alt 1. One panel for each driver, with the controls that driver reports it can take. Tape B has one panel in either light type.

![A tunable white driver: 1 level, 2 power, 3 dim buttons, 4 colour temperature, 5 fade](../img/playground-level.png)

| Control              | Does                                                                                                                                                                                                             | Sends                                                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Live, Commit         | Live sends as a control moves. Commit sends nothing until Apply                                                                                                                                                  |                                                                |
| Level                | Output % and arc level, edited as either. The slider marks the driver's minimum and the ceiling                                                                                                                  | DAPC                                                           |
| Power                | Off, and back to the last level                                                                                                                                                                                  | OFF, GO TO LAST ACTIVE LEVEL                                   |
| -1, +1               | One arc level down or up                                                                                                                                                                                         | STEP DOWN, STEP UP                                             |
| Dim down, Dim up     | Dims while held                                                                                                                                                                                                  | DOWN, UP, repeated                                             |
| Whites, Colours      | For a driver that takes both: which of the two controls below the panel shows. For tape B in 5C the second reads "Colour and white"                                                                              | Nothing until a colour is set                                  |
| Colour temperature   | Kelvin and mirek, within the driver's limits                                                                                                                                                                     | The Tc sequence, then ACTIVATE or the level                    |
| Colour, Raw channels | A hue and saturation picker, with a slider for each further channel the driver has, or every channel as a slider. For tape B in 5C the further ones are "Warm white (W)" and "Cool white (A)". In C5 it has none | The RGBWAF sequence. In 5C, a DAPC to each output that changes |
| Fade                 | The driver's fade, from the values it has. The line under it says which setting is used and why                                                                                                                  | SET FADE TIME or SET EXTENDED FADE TIME                        |
| Inspect              | Shows this driver's stored values in the inspector                                                                                                                                                               |                                                                |

Under a control, a line says what was sent, and why if it was clamped or refused. The bench preview at the foot draws both tapes on one scale. It is an estimate from placeholder tape data.

In Live mode a moving level control sends the newest value as soon as the bus and the flash limit allow, as a DAPC sequence so the driver dims smoothly. It does this on every driver and every target. A colour control on tape B in 5C does the same while it moves, where the bus is fast enough and no fade is set. The hasseb is not fast enough.

## Devices

Alt 2.

### Tape B's light type

The first section. It says whether tape B's driver is one colour light (C5) or five plain dimmers that the app drives as one (5C). [Tape B in C5 and 5C](../guide/15-tape-b.md) is the chapter on it.

| Control                               | Does                                                                                                                                                                                            |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C5, 5C                                | Sets the light type. Tape B is switched off first and whatever is running is stopped. The simulated driver changes with it. A real driver is looked at again, and is changed at its own buttons |
| The state beside it                   | What tape B's driver was found to be. On the simulator, "The simulated driver follows this setting."                                                                                            |
| The numbered steps                    | Shown when the driver and the setting differ: which buttons to press                                                                                                                            |
| Check again                           | Hardware and Both only. Looks at the driver again, which takes 2 to 4 s. If it now matches, tape B is switched off, read and given its safety profile                                           |
| What each address lights              | In 5C only: a colour for each of A1 to A5. Choosing one swaps it with the address that had it. It starts as red, green, blue, warm white, cool white. A change switches tape B off              |
| PWM frequency on the driver's display | A note for you: F1, F2, F4, F8 or FA, for 1, 2, 4, 8 or 16 kHz, or "not noted". DALI cannot read or set it, and nothing in the app depends on it                                                |

While the driver is not in the light type the app is set to, nothing but OFF is sent to tape B, and the banner says so.

### The rest of the page

![The inventory: 1 scan again, 2 the safety profile's state, 3 how the driver is driven](../img/devices-inventory.png)

| Section            | Holds                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inventory          | What each driver reports: device types, physical minimum, MIN, MAX, power-on and system failure levels, fades, colour. Tape B in 5C is one row, "A1 to A5", driven as "5 plain dimmers, as one light". A name you give a driver becomes an alias in the console. "Scan again" and "Write the safety profile again" |
| Unlocks            | Choose `reset` or `expert`, type its name, Unlock. "Lock all"                                                                                                                                                                                                                                                      |
| Commissioning      | Gives each driver without a short address the lowest free one, then scans and writes the profile. Needs the `reset` unlock and the word typed. Refused while tape B is set to 5C, whose five addresses have to be in a row                                                                                         |
| Simulated drivers  | Up to four more DA5-L drivers, as C2 (tunable white) or C5 (RGB and two whites). Addresses 2 to 63, or 6 to 63 while tape B is in 5C, and the page offers one from 6 up. Simulator only                                                                                                                            |
| Simulator settings | Each behaviour of the DA5-L that is not known, as a setting with a sourced default and the hardware-day test that settles it. "Presents colour as" chooses how a simulated driver reports its colour (not for tape B in 5C, which has no choice there), and "Back to the defaults" undoes every change             |
| Hardware check     | Parts 2 to 4 of the first day with hardware, each step run or recorded, with the results as a file. On the simulator the steps run against the simulated bench                                                                                                                                                     |

## Bus monitor

Alt 3.

| Control                | Does                                                                        |
| ---------------------- | --------------------------------------------------------------------------- |
| Frames, Divergence log | Every frame sent, or the differences between simulator and hardware in Both |
| Address, Source        | Filters                                                                     |
| Pause                  | Holds the list still. Frames are still kept                                 |
| Clear                  | Empties the divergence log                                                  |

![The bus monitor: 1 the filters, 2 the frames](../img/bus-monitor.png)

Each row: time, target, source, the frame in hex, the command, the address, the reply, the verdict (sent, or refused with the reason) and the wire. It keeps 2,000 frames and shows the newest 300.

## Settings

Alt 4.

| Setting                                            | Values                     | Notes                                            |
| -------------------------------------------------- | -------------------------- | ------------------------------------------------ |
| Playground sends                                   | Live, Commit               |                                                  |
| Reduce motion                                      | As the system says, Always |                                                  |
| Console history keeps                              | Lines, 1,000 by default    |                                                  |
| Leave lines that start with a space out of history | Off, on                    |                                                  |
| Verify mode                                        | On, off                    | An expanded history line is shown before it runs |

Below them: export and import of the workspace, records set aside (a stored record that failed its checks, kept and not deleted), and the keys.

Preferences are kept in this browser only. Unlocks, the panic latch and the connection are not kept: a reload starts with none of them.

## Scripts

Alt 5. See [Scripts](scripts.md).

| Control                  | Does                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| The list                 | Built-in and saved scripts. `first-light` is built in                                      |
| New, Import              | A new script, or one from a text file                                                      |
| The text                 | One command a line. The line under it says whether it parses, with each error and its line |
| Save, Run in the console | It runs the saved text, never unsaved text                                                 |
| Export, Delete           | A text file, or removal after a confirmation                                               |

## Visualiser

Alt 6. See [Visualiser](visualiser.md).

## Looks

Alt 7. See [Looks, sequences and effects](design.md).

| Section                   | Holds                                                                                                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library                   | Named looks: a level, a colour and an optional fade. "Colour and white" has a slider for each white beside the picker. Nothing is sent until one is written or recalled |
| Slots                     | For the chosen driver, its 16 scene slots: which look is in each, the state, Write, Recall, Empty. "Read the slots again"                                               |
| Recall on several drivers | One slot on every driver or on a group, with an optional fade first. While tape B is in 5C the groups stop at 14, because the app keeps 15                              |

## Sequences

Alt 8. Built-in sequences, saved ones, and an editor of steps with a preview of every change before it runs. The preview says when tape B will show the nearest colour, how long changes wait for each other, and when the bus cannot carry the plan.

## Effects

Alt 9. Ten effects, their settings as sliders, the drivers they go to, the bus cost and a preview.

## Switches

Alt 0. See [Switches](switches.md).

## Manual

F1. This manual. The inspector is hidden here to give the text the width.
