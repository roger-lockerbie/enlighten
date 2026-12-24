---
title: Refusals and messages
order: 11
---

# Refusals and messages

What the app says when it turns something away, and what to do. The exact words vary with the address and the value: look for the phrase.

## From the governor

| It says                                                                                                        | Means                                                                                                                                    | Do                                                                           |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `clamped to the ceiling`                                                                                       | The level was sent, as the ceiling                                                                                                       | Nothing, or raise the ceiling                                                |
| `Level lowered to n so the colour mix stays under the ceiling`                                                 | The channels add up to more light than the ceiling allows, or on hardware the app does not know the colour. n is the level that went out | Nothing. On hardware, send the colour again                                  |
| `This would take the light above the ceiling`                                                                  | A colour, or a scene, would go over the ceiling and cannot be sent lower                                                                 | Lower the level first. On hardware, store the scene again                    |
| `Flash limit: more than three flashes a second`                                                                | The change would be a fourth flash inside one second. The bracket names the light, or `room`                                             | Wait. The console waits for you, and it is never much over a second          |
| `Flash limit: more than three red flashes a second`                                                            | The same, for strong red coming and going                                                                                                | The same                                                                     |
| `A newer change took its place`                                                                                | Something was asked of the same light while this one waited, and the light shows that                                                    | Nothing. Ask again if you want this one                                      |
| `It was switched off since`                                                                                    | OFF came while this one waited, so it was not sent. A line for several lights still goes to the others                                   | Ask again to have the light on                                               |
| `is held: the simulated bench is being rebuilt`                                                                | The driver's address is being changed in the simulator, and takes only OFF until that is done                                            | Wait. The console waits for you                                              |
| `is held: tape B is set to 5C in the app and its driver does not match`                                        | Tape B's driver is in the other light type, has no address, or does not answer. Only OFF is sent to it                                   | Follow the steps on the Devices page, or set the app to the other light type |
| `is held: tape B's light type is being checked`                                                                | The app is looking at the driver, which takes 2 to 4 s                                                                                   | Wait                                                                         |
| `is held: tape B's light type is not known yet`                                                                | The check had no answer, or the driver was not set up after it: a reply was lost, or Panic stopped it                                    | "Check again" on the Devices page                                            |
| `Only one RESET in 10 s`                                                                                       | A second RESET came too soon                                                                                                             | Wait                                                                         |
| `is not verified`                                                                                              | The driver's safety profile has not read back                                                                                            | `profile` to see why, `profile apply` to write it again                      |
| `Panic is latched`                                                                                             | Panic is on                                                                                                                              | Resume, or `resume`                                                          |
| `needs the reset unlock`, `needs the expert unlock`                                                            | The command is behind an unlock                                                                                                          | `unlock reset` or `unlock expert`, if you mean it                            |
| `accepted only from a person`                                                                                  | A script, sequence, effect or switch tried a command a person must send                                                                  | Type it                                                                      |
| `reads DTR0, which is unknown`                                                                                 | The command uses a register the app cannot vouch for                                                                                     | Set it first: `dtr0 <value>`                                                 |
| `the value is above the ceiling`                                                                               | A stored level (MAX, MIN, a scene, power-on) would be above the ceiling                                                                  | Lower the value, or raise the ceiling first                                  |
| `refused always`                                                                                               | The command is never sent: identify, memory writes, calibration and the like                                                             | Nothing. It is blocked on purpose                                            |
| `does not report colour temperature control`, `does not report RGBWAF channels`, `the gear does not report Tc` | A colour command the driver cannot take                                                                                                  | Use the other colour command. `devices` shows which                          |
| `The inventory is stale`                                                                                       | A group or broadcast was used after an address changed                                                                                   | `scan`                                                                       |
| `Gear without a short address is on the bus`                                                                   | A group or broadcast would reach a driver the app cannot check                                                                           | Give it an address, on the Devices page                                      |

## On Hardware and Both

The governor's messages are the same as on the simulator. These are the connection's.

| It says                                         | Means                                                                       | Do                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `Hardware: disconnected`, `Hardware: no hasseb` | The server or the hasseb is not there                                       | Reconnect in the banner. Check the server's terminal                                   |
| `Tape B is left alone`                          | A banner: tape B's driver was not found in the light type the app is set to | Open Devices, which says what was found and what to press                              |
| `Not checked ahead on hardware`                 | Check does not run on these targets                                         | Check on the simulator first. Run works: the governor judges each change as it is sent |

## From the console

| It says                                                         | Means                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Unknown command`                                               | Not a command of either kind. `help -k <word>` to find one                                                                                                         |
| `names commands for more than one device type`                  | Put `dt6-` or `dt8-` in front                                                                                                                                      |
| `needs an address`                                              | Give one, or set a default with `use`                                                                                                                              |
| `A script is running`, `A line is still running`                | Ctrl-C stops it                                                                                                                                                    |
| `cannot be used in a script`                                    | The command is for a person at the console                                                                                                                         |
| `explain covers commands that send DALI frames themselves`      | `explain` does not list what `scan`, `cap`, `panic` and the like send                                                                                              |
| `which C5 cannot light at once: it shows the nearest colour`    | A note, not a refusal. The line had white and colour together, and tape B is in C5                                                                                 |
| `Tape B is left alone until its driver is in`                   | Its driver is not in the light type the app is set to. The Devices page says what to do                                                                            |
| `Tape B's driver is being checked. Try again in a few seconds.` | The app is looking at the driver. Wait for the Devices page to say what it found                                                                                   |
| `The drivers are still being read. Try again in a moment.`      | A command to a group or to all, with tape B in 5C, before the scan is over. OFF goes, and address 1 on its own works at once                                       |
| `The drivers have not all been read.`                           | The same, after a scan that was stopped. Choose "Scan again" on the Devices page                                                                                   |
| `is fading. Write the look once it has finished.`               | Writing a slot would stop the fade                                                                                                                                 |
| `In C5 the two whites share one level`                          | A note. `rgb` set the whites below full without a level, and C5 has no level for each white. Set one with `level`                                                  |
| `no reply`                                                      | No driver answered. The address may be empty                                                                                                                       |
| `A colour may be loaded in the driver and not activated`        | `scene store` reads the colour that is lit, and the driver cannot say it for sure while another colour waits. Send the colour again with `tc` or `rgb`, then store |
| `A fade is running. Store the scene once it has finished`       | `scene store` hands the lit colour to the driver, which would stop a colour fade.                                                                                  |
| `framing error`                                                 | More than one driver answered at once: a query to a group or to all                                                                                                |
| `fault:`                                                        | The transport failed. The frame may or may not have reached the bus, so the app treats what it could have changed as unknown                                       |

## From the planner

| It says                                                           | Means                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The governor would refuse` and a rule                            | Check or Run found a change the governor would not send. Nothing ran                                                                                                                                                                                    |
| `is off. Set a level first`                                       | An effect moves around the level a light is at                                                                                                                                                                                                          |
| `it shows the nearest colour`                                     | A note. A step has white and colour together, and tape B is in C5. The plan runs                                                                                                                                                                        |
| `is scaled down to it, with its hue kept`                         | A note. The outputs of a mix add up to more than the ceiling, so all are lowered together                                                                                                                                                               |
| `of the frames the bus carries`                                   | The plan needs more than the bus has, so its changes run late. Use fewer drivers or a slower setting                                                                                                                                                    |
| `The longest a change waits`                                      | Changes queue behind each other, by the time it gives                                                                                                                                                                                                   |
| `Panic is on. Resume first.`                                      |                                                                                                                                                                                                                                                         |
| `Stopped: Stopped by a person.`                                   | Stop was chosen                                                                                                                                                                                                                                         |
| `At 1 s, A1, and 2 more changes like it:` and a rule              | What the governor changed in the plan, when it came first, counted from the start, and in how many more changes. Check says `and again as it repeats` for a plan that repeats. Three kinds are told, and the rest are counted as `more kinds of change` |
| `Tape B's light type changed`, `Tape B's driver is being checked` | Why a run or a script stopped. Start it again when the top bar says verified                                                                                                                                                                            |
| `Tape B was left alone.`                                          | At the end of how a run went. Its changes for tape B were not sent, because its driver is not in the light type the app is set to                                                                                                                       |
| `Stopped at a refusal`                                            | On a run, the governor turned a change away. A run waits up to half a second for one change                                                                                                                                                             |
| A time by the wall clock, in the report                           | The run's own clock and the wall clock differ by more than a second: the page was suspended                                                                                                                                                             |

## From the Devices page

| It says                                                                | Means                                                                                                                                |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| mismatch: "should read X, and reads Y"                                 | A value of the safety profile read back differently. The driver stays unverified. `profile` in the console says "expected X, read Y" |
| not yet confirmed on hardware                                          | A line of the profile rests on behaviour the DA5-L has not been seen to have                                                         |
| "In 5C, tape B takes addresses 1 to 5, and a simulated driver is at"   | 5C was refused. Move or remove the driver it names                                                                                   |
| "Tape B is in 5C and takes addresses 1 to 5"                           | A simulated driver was refused at 2 to 5. Choose an address from 6 up                                                                |
| "Tape B is set to 5C. Commissioning gives addresses in a random order" | Commissioning is refused in 5C, whose addresses have to be in a row. Set 01 at the driver's buttons                                  |

"Tape B's light type" says what the driver was found to be:

| It says                                                                    | Means, and what to do                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| "The simulated driver follows this setting."                               | The simulator is the target. Nothing to do                                                             |
| "Tape B's driver is looked at when the hardware is connected."             | Connect, on Hardware or Both                                                                           |
| "Tape B's driver has not been looked at yet."                              | Choose "Check again"                                                                                   |
| "Tape B's driver is in 5C, at addresses 1 to 5." or "in C5, at address 1." | It matches the setting                                                                                 |
| "The app is set to 5C, and tape B's driver is in C5."                      | They differ, this way or the other. Follow the button steps, or set the app to match                   |
| "Nothing answers at address 1, and a driver on the bus has no address."    | The usual state just after a change at the buttons, with FF on the display. Set 01, then "Check again" |
| "Nothing answers at address 1."                                            | The driver has no power, or its display shows another address                                          |
| "Two drivers answer at address"                                            | Something else is at one of tape B's addresses. Give one of them another address at its buttons        |
| "at address 1 there is"                                                    | What answered is neither C5 nor 5C. The sentence says what it is                                       |
| "Not known yet"                                                            | A reply was lost, or the driver could not be set up and the line says why. Choose "Check again"        |

## From an import

| It says                                           | Means                                                                                                        |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| "Tape B would be in 5C and take addresses 1 to 5" | The file was refused whole: a simulated driver is in the way. The sentence names it, and says what to change |
| "Tape B is in 5C and"                             | The same, with tape B in 5C already. Set it to C5 on the Devices page, or take the driver out of the file    |
| "Tape B's light type was not changed"             | The rest of the file was imported. The sentence gives the reason                                             |
