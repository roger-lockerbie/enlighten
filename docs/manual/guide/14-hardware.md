---
title: The first session on hardware
order: 14
---

# The first session on hardware

Everything in this guide so far ran on the simulator. This chapter is about the real tapes. They have been on the bench twice, on 2026-12-22 and 2026-12-23, and what those days showed is written in. What has not been tried is marked.

> [!WARNING] Untried on hardware (HW-04)
> The start-up steps below worked on both days, with a hasseb at firmware 2.3. Other firmware has not been tried.

## Before any light

| Check                                                                                                                                                 | Why                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Driver A is at light type C2, address 0. Driver B is at address 1, in the light type set on the Devices page: C5, or 5C, which takes addresses 1 to 5 | The app checks driver B against that setting, and leaves tape B alone if they differ                                                |
| The server's terminal is within reach of the bench                                                                                                    | Ctrl-C there turns the lights off, whatever the browser is doing                                                                    |
| The room can take a tape at full for a moment                                                                                                         | The drivers hold their own settings from before, and the app has not yet written its ceiling to them                                |
| You can reach the drivers' mains supply                                                                                                               | It is the one stop that needs no software. If the bus loses power, a lit tape stays lit and nothing on the computer can change that |

## Start

1. `pnpm build`, then `pnpm server`. It prints an address.
2. Open the address. Choose Hardware.
3. Wait. The app checks which light type tape B's driver is in, scans the bus, then writes its safety profile to each driver and reads it back. The top bar counts the drivers as they verify. A tape that was lit when the app connected is switched off.

`pnpm server:demo` does all of this with a fake hasseb and a fake bench. Run it once beforehand to see the steps with nothing at stake.

## What is the same, and what is not

The app drives real drivers by the same rules as simulated ones. Everything in the earlier chapters works: fades on level and on colour, live sliders, groups and `all`, both tapes changing at once, looks, sequences, effects and scripts. A colour and its level go together, and no change waits for the one before it to settle.

There is one limit on how light may change, on every target: no light, and not the room, flashes more than three times in any one second. [Fades](05-fades.md#fades-and-the-flash-limit) has it.

| What differs                                    | Why                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Everything is slower                            | The hasseb carries about six frames a second, against about thirty on the simulated bus. A colour temperature with its level is five frames, about 0.8 s. A colour with its level in C5 is six, about 1 s. In 5C it is up to five, about 0.8 s, and the outputs change one after another                             |
| Changes to several tapes come one after another | Each has its own frames. A group or `all` reaches every tape with one frame                                                                                                                                                                                                                                          |
| A sequence or an effect is not checked ahead    | The check runs on a copy of the simulated bench. On hardware the governor judges each change as it is sent                                                                                                                                                                                                           |
| The ceiling can hold tape B lower than you ask  | In C5, while tape B is lit by its colours and the app has not set one since it last scanned, it counts every channel as full. The level is then held to about a third of the ceiling, 13% at the default, and the reply says "Level lowered to 179 so the colour mix stays under the ceiling". Send the colour again |

> [!WARNING] Untried on hardware (HW-11)
> Both tapes changing at once has not been tried on the bench: a level or a colour to a group or to all, and a fade on each tape at the same time. Up to 2026-12-23 the app sent a change of light to one tape at a time.

## A first few lines

```console
tc 0 2700K 20%
fade 0 4s
tc 0 5000K 30%
off all
```

The second colour and level fade together over 4 seconds. Then both tapes:

```console
fade all 0s
level all 10%
off all
```

`run first-light` walks the whole bench: both tapes, each alone, the two whites of tape A, and each colour and white of tape B. It stops at each step and tells you what you should see. Its levels ask for full and are sent as the ceiling. It runs in C5 and in 5C. In 5C it is also a check of what each address lights: if "Tape B red only" shows another colour, [put the order right](15-tape-b.md#tell-the-app-what-each-address-lights) on the Devices page.

## Both, and the divergence log

Choose Both and the simulator follows every frame and predicts each answer. Where the real driver answers differently, the difference goes to the divergence log on the Bus monitor page.

A divergence is not a fault. It is the simulator being wrong about something, which is the most useful thing a day at the bench can find. Each one points at a setting under "Simulator settings" on the Devices page: change the setting to what the driver did, and the simulator is right from then on.

> [!WARNING] Untried on hardware (HW-05)
> On 2026-12-23 eight commands on both tapes gave no divergence, with no fades among them. Expect the first ones in fades, which Both has not followed yet. The driver in C5 reports colour temperature beside three colour channels, and lights its whites or its colours, never both. On the bench `tc 1` drives the whites and `rgb 1` the colours. The simulated bench matches. In 5C, Both has not been tried.

## The hardware check

The Devices page has a "Hardware check" section. It holds three parts of the first day's plan: reading both drivers, the transport, and the safety profile. Each step is run or recorded there, and "Show results", then "Save as a file", keeps the record. The other parts of the plan (the hasseb before the bench is wired, behaviour, light, Both, and what the bench sessions left over) are worked from `docs/TEST_PLAN.md` section 10. On the simulator the same steps run against the simulated bench, which is a way to rehearse them.

## If something goes wrong

| It happens                | Do                                                                                                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Light you did not expect  | Escape twice. Or Ctrl-C in the server's terminal                                                                                                                                 |
| "Tape B is left alone"    | Its driver is not in the light type the app is set to. Devices says what was found and which buttons to press. [Chapter 15](15-tape-b.md#on-the-real-driver) goes through it     |
| "Hardware: disconnected"  | Reconnect in the banner. The app has forgotten what it knew and will scan again                                                                                                  |
| A driver will not verify  | The Devices page shows the value expected and the value read. `profile apply` writes it again                                                                                    |
| The page is slow or stuck | Close the tab, or Ctrl-C in the server's terminal. The server turns the lights off when the connection goes. A page that is stuck but still connected does not do that by itself |

> [!WARNING] Untried on hardware (HW-01)
> Panic's OFF goes out about 180 ms after the key press when the bus is idle, and about 490 ms after at worst. Those figures come from a stand-in set to the delays measured on the bench, not from the bench itself, so keep the server's terminal in reach as well.

## Afterwards

Each day at the bench ends with facts where there were assumptions. The simulator's settings are corrected, and this manual is corrected from [the hardware ledger](../hardware-ledger.md), which lists every statement in it that was written without a driver to check it against.

## What to keep from this chapter

- Keep the server's terminal within reach.
- On hardware everything works as it does on the simulator, about five times slower to send.
- A divergence in Both is the simulator learning something.
