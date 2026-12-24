---
title: Hardware
order: 9
---

# Hardware

The app has driven the real bench on two days, 2026-12-22 and 2026-12-23, with both tapes, and with tape B in C5. What was measured is stated as fact on this page. What has not been tried is marked.

## What is needed

|           |                                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Interface | A hasseb USB DALI Master, plugged into the computer that runs the server                                                                                                                               |
| Drivers   | Two Skydance DA5-L: A at light type C2, address 0. B at light type C5, address 1, or at 5C, addresses 1 to 5, as set on the Devices page. Addresses and light types are set on the drivers' own panels |
| Server    | Python 3.11 or later, set up once as `server/README.md` says                                                                                                                                           |
| Browser   | Chrome or Brave, in a profile kept for this app                                                                                                                                                        |

## Start

| Step | Do                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------ |
| 1    | `pnpm build`, then `pnpm server`                                                                                   |
| 2    | Open the address it prints. It carries a token that works once                                                     |
| 3    | Choose Hardware, or Both                                                                                           |
| 4    | Wait for the check of tape B's light type, the scan and the safety profile: the top bar shows the drivers verified |

To reload the page, press Enter in the server's terminal for a fresh address. `pnpm server:demo` runs all of this with a fake hasseb and a fake bench.

> [!WARNING] Untried on hardware (HW-04)
> These steps worked on both days with a hasseb at firmware 2.3. Other firmware has not been tried. If the hasseb does not connect, the banner says "Hardware: no hasseb" or "Hardware: disconnected" with the reason.

## Three targets

| Target    | Frames go to                           | Replies come from                             | Use it for                           |
| --------- | -------------------------------------- | --------------------------------------------- | ------------------------------------ |
| Simulator | The simulated bench                    | The simulator                                 | Design, and anything risky, first    |
| Hardware  | The server and the hasseb              | The real drivers                              | Running the bench                    |
| Both      | The server, with a simulator following | The real drivers, compared with the simulator | Finding where the simulator is wrong |

On every change to Hardware or Both, and on every reconnect, the app forgets what it knew: every driver unverified, levels, colours and fades unknown, until the scan and the profile complete. Nothing learned from the simulator is applied to hardware.

In Both, each difference between what the simulator predicted and what the driver answered goes to the divergence log on the Bus monitor page.

> [!WARNING] Untried on hardware (HW-05)
> The simulator's DA5-L is built from documents. The real driver in C5 reports colour temperature beside three colour channels (first day on hardware, ADR 0025). It lights its whites under a colour temperature and its colours under RGB, never both, and a white or amber channel value does nothing. The console drives it either way: `tc` for the whites, `rgb` for the colours. The Playground gives it a "Whites" or "Colours" choice, and looks, sequences and effects take either kind of colour. The simulated bench has been changed to match. In 5C the driver is not a colour driver at all, and the next section is about that.

## Tape B's light type

The driver's light type and PWM frequency are set with the two buttons on its case. DALI has no command for either. The app has one setting, "Tape B's light type" on the Devices page, and checks the driver against it. [The guide](../guide/15-tape-b.md#on-the-real-driver) goes through a change step by step.

|                      | C5                                                                                                         | 5C                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Answers at           | The address on its display, 1 on this bench                                                                | Five addresses in a row from the one on its display, 1 to 5 on this bench |
| Reports              | Device types 6 and 8, a colour temperature and three colour channels                                       | Device type 6 alone at each address: plain dimmers with no colour         |
| After a change to it | No address (the display shows FF), lit at full, MAX LEVEL 254, POWER ON LEVEL and SYSTEM FAILURE LEVEL 254 | The same                                                                  |

This was read from the driver on 2026-12-23.

The app checks when it connects, when a scan is asked for, when the setting changes, and at "Check again". The check only reads, and takes 2 to 4 s. A reply that is lost is asked for again, and if it stays lost the page says "Not known yet" and never that the driver is different.

| It finds                                | What the app does                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| The light type it is set to             | At "Check again", switches tape B off first. Then it writes the safety profile to each address tape B has, and drives it as one light |
| The other light type                    | Leaves tape B alone: only OFF is sent to it. The page gives the button steps, and a banner points there. Tape A carries on            |
| A driver with no address                | Sends OFF to drivers with no address, and says to set 01 at the buttons                                                               |
| Two drivers at one of the addresses     | Leaves tape B alone, and names the address                                                                                            |
| Nothing at address 1, or something else | Says so. With the app in 5C, tape B is left alone. In C5 the address is driven as what it says it is                                  |

| To change the driver | Do                                                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1                    | Hold both buttons for about two seconds until the light type shows                                                                                                |
| 2                    | Press up or down until it shows the one you want, then leave the buttons alone until the display settles. **The tape comes on at full**, and the display shows FF |
| 3                    | Press one button once to show the address, set 01 with up or down, and leave the buttons alone until the display settles                                          |
| 4                    | Choose "Check again"                                                                                                                                              |

> [!WARNING] Untried on hardware (HW-13)
> The app's check, its button steps and the profile it writes afterwards have been run against the fake bench only.

> [!WARNING] Untried on hardware (HW-12)
> Which of the five addresses lights which colour is not in any manual. The app starts with the order printed on the driver: red, green, blue, warm white, cool white. "What each address lights" on the Devices page corrects it.

## What keeps the lights safe if something stops

| If                                              | Then                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The page is closed or reloaded                  | The server sends TERMINATE and OFF                                                                                                                                                                                                                                                                        |
| The connection falls silent for 3 seconds       | The same, and the connection closes. A page that is stuck but still connected is not silent: close its tab                                                                                                                                                                                                |
| The server is stopped, with Ctrl-C              | The same                                                                                                                                                                                                                                                                                                  |
| The connection drops                            | The app shows "Hardware: disconnected", stops running work, and sends nothing to the simulator in its place                                                                                                                                                                                               |
| The bus loses power, or the hasseb is unplugged | Nothing can be sent. Each driver goes to its stored SYSTEM FAILURE LEVEL, which the profile sets to "no change", so a lit tape stays lit at its level. On the bench a tape lit by its whites kept its colour, and tape B lit by its colours turned white. The drivers' mains supply is then the only stop |
| The hasseb stops answering                      | Seen once, on the first day on hardware: the hasseb took frames and reported nothing until its USB was replugged. A stop is then reported as not confirmed. Switch the drivers off at the mains, then replug the hasseb                                                                                   |

Keep two things within reach of the bench: the server's terminal, where Ctrl-C turns the lights off, and the drivers' mains supply, which needs no software.

> [!WARNING] Untried on hardware (HW-06)
> The server's OFF on silence and on exit put real tapes out on both bench days. A bus loss of about two seconds was tried on 2026-12-23 with the safety profile written: tape A, and tape B on its whites, kept their level and colour, and nothing changed when the bus came back. Tape B lit red kept its level and turned white as the bus went, and stayed white when it came back. All of that was in C5. A longer loss, a loss while a fade is running, and any loss with tape B in 5C have not been tried.

## What differs from the simulator

The Hardware and Both targets take the same commands by the same rules. [Safety](safety.md#on-hardware) lists what differs, and `help hardware` prints it.

|                            |                                                                                                                                                                                                                                                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Speed                      | The hasseb carries about 6 frames a second when each is confirmed. DALI itself carries about 30                                                                                                                                                                                          |
| The ceiling on colour gear | After a scan, tape B lit by its colours in C5 counts as every channel full until the app has set its colour. Its level is then held to about a third of the ceiling: arc 179, about 13%, at the default. The reply says "Level lowered to 179 so the colour mix stays under the ceiling" |
| Tape B in 5C               | A colour is up to five frames, about 0.8 s, and the outputs change one after another. A colour with its level in C5 is six frames, about 1 s, and the tape changes at the last of them                                                                                                   |
| `first-light`              | Runs as on the simulator. [The guide](../guide/14-hardware.md#a-first-few-lines) says what to expect                                                                                                                                                                                     |

> [!WARNING] Untried on hardware (HW-11)
> Two tapes changing at once, by a group, by `all` or by a fade on each, has not been tried on the bench.

## The hardware check

The Devices page has a "Hardware check" section: parts 2 to 4 of the first day's plan (read both drivers, the transport, the safety profile), each step run or recorded, with "Show results" and "Save as a file". Parts 1 and 5 to 8 are worked from `docs/TEST_PLAN.md` section 10, which is the whole plan. On the simulator the steps run against the simulated bench.

## Remote use

Run the server on the bench computer and forward the port from the other one:

```bash
ssh -L 127.0.0.1:47821:127.0.0.1:47821 bench
```

The server listens on 127.0.0.1 only, and has no option to listen anywhere else. The app does not know where you are. If you cannot see the lights, have someone at the bench who can.
