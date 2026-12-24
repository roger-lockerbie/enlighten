---
title: Safety
order: 2
---

# Safety

Everything that reaches a simulated or real driver goes through one governor: the playground, the console, raw frames, scripts, sequences, effects, switches and imports. It applies four things, in this order of weight.

| Control            | What it is                                                                                                                    | Can it be loosened               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Panic              | Stops everything and sends every light OFF                                                                                    | No. Nothing delays or refuses it |
| Flash limit        | No light, and not the room, makes more than three full flashes in any one second, because flashing light can trigger seizures | No. No unlock raises it          |
| Verified gear      | Most commands go only to a driver whose stored safety values were written and read back                                       | No                               |
| Brightness ceiling | A comfort limit on level, held by the app and written to each driver                                                          | Yes, by a deliberate action      |

![The top bar: 1 target, 2 ceiling, 3 verified drivers, 4 unlocks, 5 Panic](../img/topbar.png)

## Panic

| Way                         | Where it works                                             |
| --------------------------- | ---------------------------------------------------------- |
| The Panic button            | Top bar, on every page. No dialog and no console covers it |
| Escape, twice within 500 ms | Anywhere, an open dialog or the console included           |
| `panic`                     | The console                                                |

Panic empties the queue, stops every script, sequence and effect, and sends TERMINATE and then OFF to every address. The app is then latched: the top bar shows "Panic latched", a banner says so, and nothing is sent until you choose Resume or type `resume`. Resuming sends nothing.

> [!WARNING] Untried on hardware (HW-01)
> Through the hasseb the server waits for TERMINATE's report before it writes OFF. The OFF is written about 180 ms after the stop starts when the bus is idle, and about 490 ms after when a send-twice frame is in flight. Those figures come from the fake hasseb set to the delays measured on the bench.

If the page hangs, the bus worker stops every script, sequence and effect after 3 seconds without a heartbeat from a visible page. That stops new changes. It does not turn lit tapes off. On hardware the server turns the lights off when the connection goes away or falls silent for 3 seconds, so for a stuck page close the tab, or press Ctrl-C at the server.

## Flash limit

|                      |                                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The limit            | Three full flashes in any one second, for each light and for the room                                                                                                                                                    |
| A flash              | Two opposite turns: up and down again, or down and up                                                                                                                                                                    |
| A turn               | A change that takes the light the other way by 10% or more of the brighter light                                                                                                                                         |
| Strong red           | Red that is 80% of a light's drive or more. Its coming and going is counted the same way, on its own                                                                                                                     |
| Switching off        | Never held. OFF goes ahead of the looks and scenes that wait, and a level asked for before it is given up. A level of 0 goes as OFF where it would light the tape first. A group then goes off at once, without its fade |
| Tape B in 5C         | Its five outputs count as one light, however they are addressed, and the light between them counts                                                                                                                       |
| RESET, when unlocked | One in any 10 seconds                                                                                                                                                                                                    |

This is the published threshold for flashing light (WCAG 2.3.1), and it is the only rule about how fast light may change. It is the same on every target. With no fade running, a change that comes 170 ms or more after the one before is never held, and small moves that add up to less than 10% are not counted. For a colour on tape B in 5C, sent as the app sends it, it is 0.4 s.

A colour with its level counts once on one driver, however many frames it takes. In 5C a colour is a frame for each output it changes, and each counts. From one white to the other the tape is twice as bright for a moment, so that change is a whole flash. Where one output fades up as another fades down, the tape is dark half way, and that counts too. So does strong red that comes and goes on the way from one colour to another. So does a colour that steps up while the level is still fading down, or a level while the colour fades. An output that fades to off shows its lowest level until the end, and is counted as that. A new lowest or highest level moves a light that is outside it at once, and that counts. A fade that a new level cuts short counts for the part that ran. The limit judges what the light is predicted to do, whatever kind of command causes it.

When a console line has to wait, the console prints `waiting`, the time and the reason, and sends the line when it may, up to 10 seconds. Ctrl-C ends the wait. On the simulator a sequence or effect that would pass the limit is refused when it is planned, with the reason.

> [!CAUTION]
> The limit allows a light to go on and off up to three times a second for as long as something runs. It does not stop fast swaps between colours of equal brightness, apart from strong red. If anyone in the room is sensitive to flashing light, keep fast sequences off the real tapes.

One gap is known and open: a long sequence in a suspended tab (S9-T1, in `docs/SECURITY_FINDINGS.md`).

## Verified gear

On connect, after commissioning and after any RESET, the app writes a safety profile to each driver and reads every value back.

| Stored value         | Set to                                                           | Why                                                        |
| -------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------- |
| MAX LEVEL            | The ceiling                                                      | The driver itself then holds the ceiling                   |
| POWER ON LEVEL       | 0                                                                | The tape stays off when power returns                      |
| SYSTEM FAILURE LEVEL | 255 (no change)                                                  | The tape does not jump if the bus fails                    |
| MIN LEVEL            | Lowered to the physical minimum, only if it is above the ceiling | So MAX LEVEL can be set                                    |
| Dimming curve        | Checked, not written: it must be the standard curve              | A linear curve would make an arc level mean far more light |

A driver is verified only when every read-back matches. The top bar counts verified drivers, and each driver shows one of three states. In 5C the profile is written to each of tape B's five addresses. It counts as one driver, and is verified when all five are.

| State    | Meaning                                                                   |
| -------- | ------------------------------------------------------------------------- |
| verified | MAX LEVEL matches the ceiling and the profile read back                   |
| pending  | A write is on its way, or not read back yet                               |
| mismatch | A value read back differently. The Devices page shows expected and actual |

An unverified driver accepts DAPC, OFF, queries and DTR writes only. `profile` shows the state, `profile apply` or Re-apply profile in the inspector writes it again.

> [!WARNING] Untried on hardware (HW-02)
> Two lines of the profile rest on behaviour the DA5-L has not been seen to have: that POWER ON LEVEL 0 keeps the tape off, and that a warm colour stored with it is the colour it starts with. The inspector marks the power-on line "not yet confirmed on hardware", and `profile` lists both.

## Brightness ceiling

|                  |                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Default          | 40%, stored as arc level 220 (39.5%)                                                                                                                                                                               |
| Set as           | Output %, rounded down to an arc level. The control shows both                                                                                                                                                     |
| Lowering         | At once. The governor uses it for the next command, MAX LEVEL is rewritten in every verified driver, and any tape above it is turned down                                                                          |
| Raising          | You confirm by typing the new value. A script, sequence, effect, switch or imported file cannot raise it                                                                                                           |
| Lowest           | A driver's physical minimum. Lower is refused, with the lowest value that driver can hold                                                                                                                          |
| Colour gear      | The arc level times the sum of the channel levels is held to the ceiling. Only the app can hold this part. In 5C the levels of tape B's five outputs are added up in the same way, and a mix is lowered as a whole |
| A level above it | Sent as the ceiling, and the reply says `clamped`                                                                                                                                                                  |

Open it from the Ceiling button in the top bar, or use `cap` in the console: `cap` shows it, `cap 30%` or `cap 200` sets it.

The ceiling is a comfort feature, not the safety control. It holds on the ordinary paths, for drivers that are verified. RESET is the known way round it: RESET sends a driver to full output and puts MAX LEVEL back to 254, so it is blocked by default.

## Unlocks

An unlock lasts until the page reloads or you lock it. You type its name to confirm. A script cannot unlock.

| Unlock   | Allows                                                                                     | Still limited by                                                                                         |
| -------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `reset`  | RESET, addressing and the search commands, from a person                                   | RESET goes to one short address, is followed by OFF and the profile, and is limited to one in 10 seconds |
| `expert` | Commands that store colour limits, gear features or a dimming curve, each with a read-back | A person only                                                                                            |

`unlock <name>` and `lock [<name>]` in the console, or the Devices page. "Lock all" in the top bar drops every unlock.

## On hardware

The Hardware and Both targets hold to the same rules as the simulator. Fades, colours, groups, broadcast, live sliders and several drivers at once all work there. What differs:

| What                                     | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The ceiling on colour gear               | A driver lit by its colours counts as every channel full until the app has set its colour, so its level is held to about a third of the ceiling with three channels. This is tape B in C5: in 5C each output's level can be read, so it does not arise. Setting a colour ends that. A scan, a fault, a RESET or a new address brings it back. A driver that says it is lit by its whites has the whole ceiling                        |
| A scene the app did not store since then | Counts the same way, and is refused if its level could be above the ceiling at the brightest mix                                                                                                                                                                                                                                                                                                                                      |
| Tape B in the other light type           | While its driver is not in the light type the app is set to, nothing but OFF is sent to it. [Hardware](hardware.md#tape-bs-light-type) has the check                                                                                                                                                                                                                                                                                  |
| Gear the scan could not read             | Counts as changing with every command that reaches it, for the flash limit. A frame that failed leaves its driver unread until the next scan, and shows it as not verified. Until then a fade the driver still has may not be counted, so choose "Scan again" before going on                                                                                                                                                         |
| A fade on one light while another steps  | On the real tapes the flash limit can miss some of the flashes this makes in the room. In the simulator, with one light fading over 0.7 s and another stepping the other way as fast as the hasseb goes, the worst second had five and a half. A light on its own is not affected. In 5C this includes two outputs of tape B sent levels by address, and group scenes with a fade of 0.2 to 0.4 s recalled one straight after another |
| Two tapes that fade into each other      | As one tape fades up and the other down, the room is darker half way, and the flash limit does not count that. With fades of 0.1 to 0.4 s it can make four flashes a second through the hasseb, and six in the simulator. Each tape by itself is counted                                                                                                                                                                              |
| A colour jump with a fade, in C5         | A scene, a typed line or a script can jump tape B from its whites to a colour and fade its level at the same time. The flash limit takes that as one change. Sent again and again with a fade of 0.1 to 0.3 s, and with tape A brighter, it can make four flashes a second through the hasseb, and six and a half in the simulator                                                                                                    |
| Speed                                    | The hasseb carries about 6 frames a second                                                                                                                                                                                                                                                                                                                                                                                            |

`help hardware` prints a short form of this in the console.
