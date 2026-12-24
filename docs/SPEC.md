# Specification

This is what Enlighten does and how each requirement is judged done. It follows `docs/BRIEF.md` (R1 to R16, S1 to S6) and the owner's decisions in `docs/research/SUMMARY.md`. Where this document and the brief differ, this document is the authority. The reasons for the main choices are in `docs/adr/`.

Each acceptance item has an ID such as R6.2. Section 11 maps every requirement to its items and to the tests in `docs/TEST_PLAN.md`.

Terms: **arc level** is DALI's 0 to 254 level. **Output** is light output as a fraction of the driver's full scale on the standard curve. **Verified** describes an address whose safety profile (S1) has been written and read back. **Transaction** is a short group of frames that must not be split.

## 1. Output targets and devices

**R1. Simulator first, hardware later.**

- R1.1 The top bar has one control with three values: Simulator, Hardware, Both. It can change at any time. Changing it stops running scripts, sequences and effects first, and never sends a level by itself.
- R1.1a The hardware has its own governor state, separate from the simulated bench's. On every change of target to Hardware or Both, and on every connect and reconnect, that state is reset: every address unverified, DTR0 to DTR2 unknown, levels, colours and fades unknown (the flash limit counts one turn for every command to such gear), and the inventory stale, until the scan and the safety profile complete. Nothing learned from the simulator is ever applied to the hardware.
- R1.2 Simulator needs no server and runs in current Chrome, Firefox and Safari.
- R1.3 Hardware and Both are offered only when the page was loaded from the hardware server with a session token. Otherwise they are shown disabled with one line saying how to start the server.
- R1.4 In Hardware and Both, every frame goes to the server, and replies come from the hardware. A shadow simulator follows every frame that was sent, so the governor, the bench preview and the visualiser always have a prediction.
- R1.5 In Both, the shadow's answer to each query is compared with the hardware's, and a slow background check (QUERY ACTUAL LEVEL for each known address, at most one query a second when the bus is idle) compares levels. Every difference goes to a divergence log with the frame, both answers and the time.
- R1.6 The simulator models the DA5-L and nothing else. Each unknown in `docs/research/da5-l.md` and `docs/research/dali.md` section 16 is a profile setting with the researched default, editable on the Devices page and listed in the hardware-day plan. These settings shape the simulated bench only. On Hardware and Both, what a driver can do comes from what it reports and its scan, never from a stored or imported setting. The one exception is which colour each of tape B's outputs lights in 5C, which no reply gives (R14.4).
- R1.7 The simulated bus is never faster than 29.1 ms for a command, 42.1 ms for a query and 56.7 ms for a send-twice pair. The defaults are 31.2, 46.7 and 59.4 ms.
- R1.8 If the hardware connection drops, the target falls back to showing "Hardware: disconnected", running work stops, and nothing is sent to the simulator in its place without the user choosing Simulator. The app then treats all gear as off with its state unknown (R1.1a).
- R1.9 A transport fault on a frame (the hasseb did not answer) leaves everything that frame could have changed unknown: the target's level, colour and fade, and any DTR it writes. Running work stops. The frame may have reached the bus, so it is not treated as unsent. A scan makes it known again.

**R14. Both tape types.**

- R14.1 The simulator starts with the bench's two drivers: a DA5-L in C2 at address 0 with tape A, and a DA5-L from address 1 with tape B, in the light type the app is set to (R14.3). In C5 driver B presents as the bench measured it: one address, with colour temperature beside three RGBWAF channels, lighting its whites or its colours (ADR 0025). In 5C it is five plain dimmers of device type 6 at addresses 1 to 5, one for each output.
- R14.2 The visualiser can have up to six mounts. Each mount chooses a tape type and binds to an address. Addresses beyond the bench's two exist in the simulator only, and are marked "simulated only" in Hardware and Both.

**Tape B's light type** (Stage 12b, ADR 0029). Tape B's driver is put in C5 or 5C with the buttons on its case. DALI can do neither. The app drives the tape as one light in both.

- R14.3 The light type is one setting on the Devices page, C5 (the default) or 5C. It is kept in the preferences and in a workspace file (section 8), and only a person changes it. The simulated driver changes with it: it is switched off, built again in the new light type and scanned. With hardware connected, the real tape is switched off and held from that moment, and the check of R14.5 starts as soon as no scan is running. A look, sequence, effect, mount, plate or name made in one light type needs no change for the other.
- R14.4 In 5C the setting also says which colour each of addresses 1 to 5 lights, because no manual and no reply gives it. It starts as red, green, blue, warm white, cool white, the order printed on the driver, until the bench confirms it. Beside it is a note of the PWM frequency shown on the driver (F1, F2, F4, F8 or FA), set by hand. The page says the app cannot check that note.
- R14.5 The check. On hardware the app asks what is at tape B's addresses when it connects, at the start of a scan, when the setting changes and on Check again. It only reads, and takes 2 to 4 s. Address 1 with a colour temperature and channels is C5. Addresses 1 to 5 with device type 6 alone, giving their places 0 to 4 in order in memory bank 0 (location 0x1A), are 5C. A silent address is asked three times before it counts as empty. When a reply stays lost the app says "not known yet", and never that the driver differs.
- R14.6 When the driver is in the other light type, the Devices page says so and gives the button steps, with what to expect: the driver resets, comes on at full and loses its address. A banner says tape B is left alone. Until the two agree, no change of light but OFF reaches it. Tape B is held in the same way when its driver has lost its address or two drivers share one, and, while the app is set to 5C, whenever the check finds anything but 5C. A check that is stopped, or that loses a reply, lets nothing go: what was held stays held, a new connection holds tape B until there is an answer, and Resume after a panic runs the check again. A driver that matched is held as well when the check or the scan stopped before its safety profile was written, or when a lost reply left an address without a MAX LEVEL that reads back at the ceiling or under. It is then switched off. A driver whose MAX LEVEL is in place is not held for a lost reply. A held driver that is lit is switched off, by the check or by a later scan, before the answer is shown. When Check again finds that the two agree, the app sends OFF before it lets tape B go, reads the driver, and writes the safety profile to each address it has (S1.1). A light that a person sets after that stays on.
- R14.7 Tape B is one light at address 1 in both light types, for the inventory, the Playground, looks, sequences, effects, plates, mounts and the console's own commands. In 5C the engine turns a level and a colour into five levels. An output gives the level's light times its channel's share, as the driver does in C5, and a colour temperature shares the light between the two whites with the total held. Only the outputs that change are sent, and the ones that get brighter go first. A DALI command typed by name and a raw frame go to the address they name, which is how one output is reached alone.
- R14.8 White and colour together. In 5C a look, a step and the Playground can light the whites and the colours at once: W is the warm white and A the cool white. C5 cannot. There, whites alone show as the colour temperature they make, colour alone is unchanged, and the two together show as the nearest colour from red, green and blue. The white counts as equal parts of the three, which is an estimate. The app says when a look is shown this way, wherever it plays, and the design itself is not changed.
- R14.9 The app keeps the five outputs in group 15 and reads that back. While the group holds those five and nothing else, it carries OFF, a fade setting, a level that is the same on all five, and the recall of a slot, so all five change in one frame. Otherwise each address is sent its own. In 5C the Looks page does not offer group 15. A look written to a slot is a level in that slot of each output, each read back, so its colour is known and not marked "assumed". A look whose outputs together would pass the ceiling is not stored. Sequences and effects send levels, so they do not wear the driver's scene memory.
- R14.10 Long colour fades. Each output fades evenly in arc level, so a fade from red to blue passes through about 6% of the light half way. On tape B in 5C, a sequence or an effect with a colour change of 4 s or longer goes by way of the colour half way. The bench compares the two (`docs/BENCH_SESSION_3.md`).
- R14.11 These are refused, with the reason: 5C while another simulated driver is at 1 to 5, a simulated driver at 2 to 5 while tape B is in 5C, a workspace file that would lead to either, and commissioning while the app is set to 5C, which could give the five outputs addresses that are not in a row. New simulated drivers are offered addresses from 6 up.

**Inventory.**

- D1 A scan finds addresses 0 to 63 with QUERY CONTROL GEAR PRESENT, asks the same of gear without a short address, then reads device types, colour type features, RGBWAF channel count and assigned colours, colour temperature limits, physical minimum, MIN, MAX, power-on and system-failure levels, fade time and rate, extended fade time, the dimming curve, gear features, all 16 scene levels and group membership. On hardware the check of tape B's light type comes first (R14.5).
- D2 The app chooses how to drive each address from what it reports: colour temperature commands if the gear is Tc capable, RGBWAF channel control otherwise. It never assumes. Amended by ADR 0025: gear that reports Tc and RGBWAF channels both takes either from the console and the engine, and lights by the colour type last activated. The Playground shows such gear one control at a time, with a choice of whites or colours. A look, a sequence step and an effect each carry their own kind of colour, and such gear takes either. Tape B in 5C is five addresses that take levels only, and the app works out its colour (R14.7).
- D3 Commissioning (address assignment) is behind the `reset` unlock and a confirmation that names what will change. It is refused while tape B is set to 5C (R14.11).

## 2. The app and its security

**R2. Security.** The rules are in `CLAUDE.md` and the threats in `docs/THREAT_MODEL.md`.

- R2.1 The built app makes no request to any origin but its own. An e2e test fails on any cross-origin request, CSP violation or console error on every page of the app.
- R2.2 The production CSP is the one in ADR 0002, with `trusted-types enlighten-worker` and no other policy.
- R2.3 Every imported file and every stored record is validated before use (section 8).
- R2.4 No text from a file, the console, a reply or a device is ever placed in the page except as a text node or an attribute value set by Svelte.

**R3. A browser app with a small local server for hardware.** See ADR 0002 and ADR 0003.

- R3.1 `pnpm start` serves the simulator. `python -m server` serves the same build with hardware, and prints the URL to open.
- R3.2 The app has no setting for a server address.

**R8. One user.**

- R8.1 Preferences are global and stored in IndexedDB. No accounts, and nothing leaves the machine.

## 3. Brightness ceiling and the safety requirements

**R6. A global brightness ceiling.** A comfort feature (ADR 0004).

- R6.1 The ceiling is set as output % and stored as an arc level, rounded down. The default is 40%, which is arc level 220 (39.5%). The control shows both.
- R6.2 Lowering takes effect at once: the governor uses the new value for the next transaction, the app writes MAX LEVEL to every verified address, and it sends a level command to any address whose level or fade target is above the new ceiling.
- R6.3 Raising needs a confirmation that states the old and new values. Scripts, sequences, effects, switches and imports cannot raise it.
- R6.4 The top bar shows the ceiling and, for each address, whether the driver's MAX LEVEL matches it: verified, pending or mismatch.
- R6.5 A ceiling below a driver's physical minimum is refused, with the lowest value that driver can hold.
- R6.6 For RGBWAF gear, arc fraction times the sum of channel fractions is held to the ceiling. This part exists only in the app. Gear that reports Tc and RGBWAF channels both lights one colour type at a time. The side that is lit counts alone: the whites as one channel, or the sum of the channels. In the simulator the app always knows which side that is. On hardware it goes by the colour it last set, the colour it stored in a scene it recalls, or the side the driver reports. Where it knows none of these, the gear counts as the brighter of its two sides (ADR 0025, ADR 0028). Tape B in 5C is five plain dimmers that light one tape, so the sum of their five levels is held to the ceiling instead, and a mix over it is lowered as a whole with its colour kept (ADR 0029).

**S1. Gear safety profile.**

- S1.1 On connect, after commissioning and after any RESET, for each address: read PHYSICAL MINIMUM, MIN LEVEL and the dimming curve. If MIN LEVEL is above the ceiling, set it to the physical minimum. Write MAX LEVEL (the ceiling), POWER ON LEVEL 0 and SYSTEM FAILURE LEVEL 255. On DT8 gear, load a warm temporary colour before the power-on write. Read every value back. On gear that takes a colour temperature, a colour load that changes nothing goes in with the failure level, and is activated once the address is verified, so that none is left waiting. While a fade is running the activation is left out, because it would stop the fade. In 5C each of tape B's five outputs is an address of its own here, with no colour to load.
- S1.2 An address is verified only when every read-back matches and the curve is standard. Any mismatch is shown against the address with the expected and actual values, and the address stays unverified.
- S1.3 The transport never repeats a configuration frame by itself. A retry is a new transaction through the governor.
- S1.4 The profile's dependence on unconfirmed behaviour (POWER ON LEVEL 0, the stored power-on colour) is in the hardware-day plan, and the UI marks those two lines "not yet confirmed on hardware".

**S2. Every command goes through the governor.**

- S2.1 Only the router (`src/engine/router.ts`) imports a transport's send. Its send takes an approval value that only the governor's `judge` can create, and panic is the one exception. The worker shell constructs transports and hands them to the router, and never sends. Lint enforces the import boundary, and a test proves the rule catches a violation.
- S2.2 The rules in section 5 hold for every source: playground, console, raw frames, scripts, sequences, effects, switches and imports.
- S2.3 The governor tracks DTR0, DTR1 and DTR2, and treats each as unknown after a command that lets gear write it.
- S2.4 A refused transaction is never sent in part. The source gets the reason as text, and the bus monitor shows the refusal.

**S3. Flash limit.** The safety control (ADR 0028). It is the only rate rule, and it holds nothing slower than strobing.

- S3.1 No light, and not the room, makes more than three full flashes in any one second, whatever the source. A flash is two opposite turns. A turn is a change that takes the light the other way by 10% or more of the brighter light. No unlock raises the limit. Tape B's five outputs in 5C are one light here: outputs that take turns count as one light that flashes (ADR 0029). More than three flashes is open in six forms (ADR 0028). Four need a fade: through the hasseb's timing, by switching outputs off in 5C, after a frame that was lost, and in the room as two lights fade into each other (S12b-P4 to S12b-P6 and S12b-K1). Two are in C5 and need none: a colour that jumps with a new level, and scenes with a colour that was stored in an earlier session (S12b-N2 and S12b-T9).
- S3.2 The limit counts steps. A step is what the commands of one transaction do to a light when they go to the same gear, one after another: from just before the first to where the light is heading after the last. One driver's colour with its level is one step. A colour in 5C is a step for each output it changes, so the light between them counts: from one white to the other at one level it goes to about twice as bright and back, which is a flash. Two tapes changed in one transaction are two steps to the room. A second level or a second colour for the same output in one transaction starts another change. A level that brings in a colour that was loaded and waiting counts as that colour too. In a light of several outputs, and in the room, what a step does at once counts as well as where it is heading, and where some outputs of one light rise as others fall, so does the light on the way: two that cross are dark half way. An output on a fade to off counts as what it shows, which is its lowest level until the end. The room between two different lights that cross is not counted (S12b-K1). One driver's own colour fade is one step, whatever it passes through. A later step that changes the driver while an earlier fade of its level or colour goes on counts for what it does at once as well, and the light is read on the way. So does a command in the same transaction that comes after one which such a fade went on through. A colour that shows at once with a new fade of the level is still one step (S12b-N2).
- S3.3 A fade cut short by the next change counts for the part that ran.
- S3.4 Strong red, 80% of a light's drive or more, is counted the same way, on its own. In a light of several outputs it is read on the way of a fade, whichever way the outputs go.
- S3.5 A transaction that would pass the limit is refused, with a time at which it has been found to pass. One that makes the turns by itself has no such time. One that comes with a second order of the same changes is tried in that order too, at once. A look applied on tape B in 5C waits for the time, up to two seconds from when it was first held, and gives way to a newer change to its light, a stop or a panic. So does a look for tape A while tape B is in 5C. A transaction that only switches off is never refused by the limit, and goes ahead of the looks and scenes that wait. A level of 0 is sent as OFF when it would first take a light up to its lowest level, or when it brings in a waiting colour that the limit or the ceiling would refuse. A change asked for before it that sets a level, has not gone, and reaches a light it switches off, is given up. A change that waits never goes over something newer asked of the same light. A request that is refused is not something newer: what gave way to it still goes.
- S3.6 On Hardware and Both, gear the scan could not read counts one turn for each change that reaches it, or as many as the gear beside it makes when that is more. While the inventory is stale or gear without a short address is present, so does gear the app has not seen, for a group, a broadcast or an unaddressed frame. A frame that faults leaves the gear it was for unread, and in every group if it could change the gear's groups. The room is then added up twice, without unread gear and with it as modelled, and either can refuse. Gear sent to its last active level counts as unread until a level is set, unless this session set the last one. The app asks for that level itself, once the fade is over and nothing else is waiting to go, three times at most. UP, DOWN and the steps set it only from a level that is known and above 0. When one of tape B's five outputs is unread, the five are one unread light.
- S3.7 The limit judges every transaction by its predicted effect, whatever kind of command it is. That includes configuration writes that move the output, such as SET MIN LEVEL and SET MAX LEVEL, which count when their second copy arrives.
- S3.8 Panic is never delayed or refused. Its OFF is counted like any other change.
- S3.9 The limit does not slow ordinary light. With no fade running, a change that comes 170 ms or more after the one before is never held, and small moves that add up to less than 10% are never counted.
- S3.10 An unlocked RESET is limited to one in any 10 seconds.
- S3.11 Addresses can be held while the app is rebuilding or checking what is at them, and tape B's while its driver is not in the light type the app is set to (R14.6). A held address takes OFF and nothing else that changes light. Only the addresses in question are held. A driver with no address can be held too, and then a command to a group or to all is refused unless it is OFF.

**S4. Panic.**

- S4.1 The Panic button is in the top bar on every page and is never covered by a dialog or the console. Dialogs are opened without the browser's modal state, with their own focus trap, so the button stays clickable. The app never uses element fullscreen, and the Permissions-Policy sets `fullscreen=()`.
- S4.2 Escape pressed twice within 500 ms triggers panic from anywhere, including the console and open dialogs. The console command `panic` does the same.
- S4.3 Panic empties the queue, stops every runner, and sends TERMINATE then broadcast OFF. On hardware the OFF follows at most the one frame already on the wire. Through the hasseb the server waits for TERMINATE's report before it writes OFF, so the OFF is written about 180 ms after the stop starts when the bus is idle, and about 490 ms after when a send-twice frame is in flight (ADR 0026, by the delays measured on the bench). The 100 ms this clause used to ask for cannot be met through the hasseb in this order. The owner kept the order (2026-12-22). Everything queued, in the app and in the server, is dropped and not sent.
- S4.4 After panic the app is latched: nothing is sent until the user chooses Resume. The top bar shows the latch.
- S4.5 If the bus worker does not confirm within 250 ms, the page ends it, which makes the server send OFF.
- S4.6 While the page is visible it sends the bus worker a heartbeat every second. If a visible page misses 3 seconds of heartbeats, the worker stops every runner, because a hung page cannot offer Panic. A hidden page sends none and is not held to this, so long sequences keep running (S5).

**S5. Long sequences keep time.**

- S5.1 Sequences, effects and scripts run in the bus worker on the clock from ADR 0010.
- S5.2 The page holds a Screen Wake Lock while one runs, re-takes it on return to the foreground, and says so if the browser refuses it.
- S5.3 A 30-minute sequence run in a hidden tab ends within 2 seconds of its planned time, with every step sent.
- S5.4 Plans use the drivers' own fades first, so a late wake-up delays the next step and does not distort a fade in progress.

Stage 9 note on S5 (ADR 0020): a plan's rows carry absolute times from the start, and the run loop sends a late row once and keeps later rows at their own times. The wake lock and the unload guard cover a script, a sequence and an effect. E-hidden runs a 2-minute chained sequence with the page hidden as the app sees it and holds it to S5.3's 2 seconds. A test cannot make a browser treat a tab as hidden, so what a browser does to a hidden tab's timers is checked by hand (`docs/TEST_PLAN.md`, section 7). A run times itself on the bus worker's clock, which stops while a page is suspended or the computer sleeps. When a run ends, its report also gives the time by the wall clock if the two differ by more than a second (S9-T1).

**S6. The UI never flashes.**

- S6.1 No animation changes luminance of a large area faster than once a second. No blinking indicators.
- S6.2 With `prefers-reduced-motion`, transitions are instant and the visualiser's camera moves cut.
- S6.3 The visualiser shows the simulator's output, which the flash limit already covers.

## 4. Features

**R4 and R13. Playground.** Section 4.1 is the capability map.

- R13.1 Each device has a panel with the controls in the map that apply to what the gear reports.
- R13.2 Every level control shows output % and arc level together, and every colour temperature control shows kelvin and mirek. Editing either updates the other.
- R13.3 Two modes. Live: a moving control sends as it moves, coalesced so the newest value is sent as soon as the bus and the governor allow, with the standard's DAPC sequence (one DAPC every 200 ms or less) for smooth manual dimming. In 5C a colour that is moving goes the same way where it fits in the 200 ms and no fade is set (ADR 0029). Commit: nothing is sent until Apply.
- R13.4 The fade picker lists the 15 standard fade times and the extended fade values, shows which the driver will use and why, and marks the gaps in the extended range.
- R13.5 A control that was clamped or refused shows what was sent and the reason beside it.
- R13.6 The bench preview shows both tapes in 2D at their relative brightness and colour from the simulator.
- R13.7 The bus monitor lists each frame with its decoded name, address, source, time, reply and the governor's verdict, and shows bus use as a percentage.

**R4. Effects** (Stage 9).

- R4.1 Built-in effects: breathe, swell and settle, colour temperature drift, hue drift, warm shift, accent tint, two-tone, notification, presence follow and sunrise, with the parameters in `docs/research/effects.md` section 3.
- R4.2 Each effect shows its frames a second per address, and the planner refuses a setting the governor would refuse, saying why.
- R4.3 Effects can address more devices than the bench has, for the visualiser.

Stage 9 note on R4 (ADR 0020): the ten effects are in `src/design/effects.ts`, each with its settings as sliders in the ranges of the research. Breathe, colour temperature drift, hue drift and two-tone repeat until stopped. The others run once. An effect moves around the level a light is at, so a light that is off is turned away with a reason, except for sunrise, which starts from off. The page shows frames a second for each address and the share of the bus. Check runs the plan on a copy of the simulated bench with the governor's own code, and a refusal, or a change the governor would make, is shown in the governor's words (R4.2). An effect is aimed at any drivers there are, in the order chosen, including simulated ones beyond the bench's two (R4.3). On Hardware and Both nothing is checked ahead: the governor judges each change as it is sent, by the same rules (ADR 0028).

Stage 12b notes on R4 and R5.4 (ADR 0029):

- The share of the bus, the frame times and the wait are worked out at the pace of the target in use. On the simulator that is DALI's own. On Hardware and Both it is the mean measured through the hasseb: 160 ms for a frame and 320 ms for one that is sent twice.
- The preview on the Effects and Sequences pages gives the longest time a change waits for the ones before it, when that is 0.2 s or more. When a plan needs more frames than the bus carries in its time, the preview says so with the share it needs, and that its changes run late. Neither stops a run.
- A colour on tape B in 5C is up to five frames, which is about 0.8 s through the hasseb.
- Hue drift and accent tint move around a colour. In C5 a tape lit by its whites is turned away with a reason. In 5C the whites stay lit and take the tint.

### 4.1 Capability map

| DALI capability                           | What a person wants                           | Control                                                                                |
| ----------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| DAPC and the log curve                    | Set brightness                                | Level slider with % and arc level                                                      |
| OFF, GO TO LAST ACTIVE LEVEL              | On and off, coming back to where it was       | Power toggle                                                                           |
| Fade time, extended fade time             | A smooth change over a chosen time            | Fade picker                                                                            |
| Fade rate, UP, DOWN                       | Hold to dim                                   | Dim up and dim down buttons that repeat while held, and the fade rate in the inspector |
| STEP UP, STEP DOWN                        | Nudge by the smallest step                    | Plus and minus beside the level                                                        |
| MIN LEVEL, PHYSICAL MINIMUM               | Know how dim it can go                        | A marker on the level slider, read from the driver                                     |
| MAX LEVEL                                 | A ceiling that outlasts the app               | The ceiling control (R6)                                                               |
| POWER ON and SYSTEM FAILURE LEVEL         | Stay dark after a power cut or a pulled cable | The safety profile panel (S1), read-only apart from Re-apply                           |
| Scenes 0 to 15                            | Save a look and recall it                     | Scene library with slot map (R5)                                                       |
| Groups 0 to 15                            | Move several tapes as one                     | Group chips on each device, and a group target in every control                        |
| DT8 colour temperature                    | Warm to cool                                  | Colour temperature slider with K and mirek, limits from the driver                     |
| DT8 RGBWAF channels                       | Colour, and the two whites                    | Colour picker with white sliders, and a raw channel view                               |
| Temporary colour and automatic activation | Change colour and level together in one fade  | Automatic: the app loads the colour, then sends the level                              |
| Colour and level in a scene               | A look that includes colour                   | Scene editor                                                                           |
| Queries                                   | See what the driver thinks                    | Device inspector, refreshed on demand                                                  |
| Status bits                               | Know when something is wrong                  | Status line on each device                                                             |
| Driver-run fades up to 16 minutes         | Night lighting that needs no app mid-fade     | Sequence planner (R5)                                                                  |
| Commissioning                             | Give a new driver an address                  | Devices page, behind an unlock                                                         |
| Raw frames                                | Try anything                                  | `raw` in the console, through the governor                                             |

**R5. Scenes and sequences** (Stage 9).

- R5.1 The app keeps a library of named looks per device: level, colour and an optional fade.
- R5.2 A look can be written to one of a driver's 16 slots and read back. The slot map shows which library look is in which slot, and marks slots whose stored value no longer matches.
- R5.3 Recall is by address, group or broadcast. A look with its own fade sets the driver's fade time first.
- R5.4 A sequence is a list of steps (target, level, colour, duration). The planner turns each step into a driver fade where one fits, chains steps where it does not, and shows every frame with its time before anything runs.
- R5.5 Built-in night presets include off to 20% at 2700 K over 25 minutes.
- R5.6 A design exports as CSV and JSON: time, address, command, values, fade.

Stage 9 notes on R5 (ADR 0020):

- A look is a name, a level, a colour (none, a colour temperature, or RGBWAF channel levels) and an optional fade. Looks are not tied to one device: the slot map says, for each address, which look is in which slot and the level that was written (R5.1, R5.2).
- Writing a look loads its colour as the temporary colour, stores the level with SET SCENE, reads the level back with QUERY SCENE LEVEL, and then loads a temporary colour that changes nothing and activates it, so that none is left waiting for the next level. A slot is verified when the driver's level, the level written and the look's level agree, and marked when they do not. No route to read a stored colour back is confirmed, so a stored colour is marked "assumed" (R5.2). Tape B in 5C keeps a look as five levels, which are read back (R14.9).
- A recall sets the look's fade first, in a transaction of its own, then sends GO TO SCENE (R5.3). On Hardware and Both it is sent in the same way (ADR 0028).
- A step has a target, a level, a colour and a duration, and may start with the step before in place of after it. The planner uses one driver fade where one fits the duration and chains fades where none does: 25 minutes is 16 and 9. The levels between chained fades are spaced evenly in arc level, which is the line one long fade would follow. A step that changes nothing sends nothing, which is how a wait is made (R5.4).
- The built-in sequences are the night fade-in of R5.5, and three added in Stage 9: a wind-down, a night light and a sunrise.
- The export has one row for each change. A repeating effect exports one period. A cell a spreadsheet would read as a formula has a single quote put in front (R5.6).

**R7. Console** (Stage 6). ADR 0006 and section 6.

- R7.1 The emacs keymap, kill ring, undo and incremental search in `docs/research/console.md` sections 1 to 5, with the departures in ADR 0006.
- R7.2 History expansion `!!`, `!n`, `!-n`, `!prefix`, `!?text?` and `^old^new`, shown for confirmation before running.
- R7.3 History persists, 1000 lines by default, set in preferences. `history` lists it and `history -c` clears it after a confirmation.
- R7.4 Every DALI command the core supports can be sent by name, and every reply is shown decoded with its raw byte.
- R7.5 Tab completes commands, addresses, scene numbers and script names.
- R7.6 The console is usable by keyboard alone and announces output to screen readers as a log.

**R9. Scripts** (Stage 6). ADR 0007 and section 7.

- R9.1 A script runs from the console with `run <name>`, shows each step as it runs, waits at `pause` for Enter, and stops on Ctrl-C or panic.
- R9.2 Scripts are stored locally and can be imported and exported as text.
- R9.3 `first-light` is built in and reproduces `tools/first_light.py` within the ceiling.

**R10, R11, R12, R15. Visualiser** (Stages 7 and 8). ADR 0008, ADR 0017 for the engine as built, and ADR 0018 for the editors, cameras and A/B view.

Stage 7 builds the light and colour engine for every mount kind, and shows one fixed hallway from one fixed camera: the defaults of R10.1, with tape A in a skirting slot on the left wall and tape B in a flush channel at 600 mm on the right, each behind a Linear Lux opal cover. The controls of R10.3 are on the page. Stage 8 adds editing the hallway and the mounts (R10.1, R11, R14.2), the cameras (R15.2), the A/B view (R12.2) and the close-up camera of R15.1.

Stage 9 note on R14.2 (ADR 0020): up to four simulated drivers can be added on the Devices page, at addresses 2 to 63 (6 to 63 while tape B is in 5C, R14.11), each a DA5-L in C2 or C5 with the default profile settings. They exist on the Simulator target only. On Hardware and Both a mount on such an address draws unlit, and says "simulated only" beside "No driver at address N".

Stage 8 note on R14.2: a mount binds to any address from 0 to 63, but the simulator has drivers only at the bench's two addresses until Stage 9. A mount bound to an address with no driver on the active connection draws unlit and says "No driver at address N", in every output mode (ADR 0018).

- R10.1 A hallway 5 m long by default, with width 1.0 to 1.5 m (default 1.2) and height 2.4 to 3.0 m (default 2.7), end walls open or closed.
- R10.2 The picture is labelled an estimate. In Hardware and Both it is labelled a prediction.
- R10.3 Exposure presets, manual exposure, white balance, a false-colour view and a probe, as in ADR 0008.
  - Exposure: night-adapted (EV100 0), evening (4), day (7), or manual from -4 to 12. It never changes by itself.
  - White balance: adapted to the scene (the default), daylight, or a chosen colour temperature from 2,000 to 10,000 K. "Adapted to the scene" follows the point on the black-body locus nearest the room's mixed light, so a saturated colour stays a colour.
  - False colour: by lux from 0.1, or by cd/m² from 0.01, over four decades, with a legend.
  - The probe: lux, how much of it came straight from a tape, cd/m², colour temperature, Duv and chromaticity, as a meter would read them. It follows the pointer, and the arrow keys when the picture has focus.
  - The page says which display colour space is in use, and that a screen cannot show LED colours at full saturation when a lit colour is outside it.
- R10.4 A DALI change shows in the next rendered frame. A geometry or material change shows within 2 seconds for one mount.
- R10.5 Solved light is kept for the four scenes used most recently and reused when a scene is seen again. A kept record that fails its checks is deleted and solved again.
- R11.1 Each wall can have a shadowline reveal at an adjustable height with a tape facing up, down or both, and a flush channel at an adjustable height (default 600 mm) facing into the hallway. Left and right are set independently or mirrored.
- R11.2 Mount defaults come from `docs/research/optics.md` section 5, and each default shows whether it is sourced or assumed.
- R11.3 Materials: walls neutral matte, ceiling white, floor light neutral matte, each adjustable by preset and by reflectance.
- R11.4 Presets with small diagrams cover the common set-ups: skirting slot, mid-wall channel, high reveal up, high reveal down, both sides mirrored.
- R12.1 Diffusers: none, clear, frosted, opal (market typical) and opal (Linear Lux), each with a transmission and a blur, from `optics.md` section 2.
- R12.2 An A/B view shows two set-ups side by side, driven by the same devices, with one exposure and one white balance.
- R15.1 Each mount chooses 60 LEDs/m, 120 LEDs/m or COB. A close-up camera shows dots where the diffuser and its distance would show them.
- R15.2 Cameras: eye-level walk, orbit, and presets (down the hall, at the wall, close on the channel).

**R17. Manual** (Stage 11b). ADR 0024.

- R17.1 The manual is the Markdown in `docs/manual/`: a guide in order, a concise reference, and three pages generated from the app's own tables (keys, console commands, DALI commands).
- R17.2 The app shows it on a Manual page, reached from the rail, F1 and `manual [<page>]`. It has a contents list, a search over titles and text, and previous and next. It keeps the page last read for the session.
- R17.3 The page draws Markdown as elements and text nodes. A link goes only to a page of the manual. A picture is one the build carries. Nothing in a page is run, and the page sends nothing: "Put in console" copies a line to the console's input and no more.
- R17.4 Every console line and script in the manual is one the app's parsers accept, and a statement about untried hardware is marked and listed in `docs/manual/hardware-ledger.md`.

**R16. Switchgear** (Stage 10). Section 10.

- R16.1 Plates with 1, 2 and 4 buttons, drawn generically with no logos.
- R16.2 Press, double press and hold work with mouse, touch and keyboard.
- R16.3 Every action a plate causes goes through the engine and the governor to the current target, and shows in the console.

## 5. Governor rules

The governor judges each transaction just before it is sent. "Ceiling" is the ceiling's arc level. "Verified" is per address. For a group or broadcast, a rule that needs a verified address needs every known member verified and a fresh inventory.

| Command                                                                                                                                                                                                                                                       | Rule                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DAPC n                                                                                                                                                                                                                                                        | Clamp to the ceiling. 0 and 255 pass. On RGBWAF gear, and on tape B's outputs in 5C, clamp further so the mix rule holds (R6.6). Flash limit.                                                                                                             |
| OFF                                                                                                                                                                                                                                                           | Allow. Never held by the flash limit.                                                                                                                                                                                                                     |
| DOWN, STEP DOWN, STEP DOWN AND OFF, RECALL MIN LEVEL, CONTINUOUS DOWN                                                                                                                                                                                         | Allow when verified. Flash limit.                                                                                                                                                                                                                         |
| UP, STEP UP, ON AND STEP UP, CONTINUOUS UP, RECALL MAX LEVEL, GO TO LAST ACTIVE LEVEL, GO TO SCENE n                                                                                                                                                          | Allow when verified. Flash limit, using the shadow's prediction of the result.                                                                                                                                                                            |
| ENABLE DAPC SEQUENCE                                                                                                                                                                                                                                          | Allow.                                                                                                                                                                                                                                                    |
| DTR0, DTR1, DTR2                                                                                                                                                                                                                                              | Allow, and record the value.                                                                                                                                                                                                                              |
| SET MAX LEVEL                                                                                                                                                                                                                                                 | Refuse if DTR0 is unknown or above the ceiling (255 counts as 254). Only the safety profile and the ceiling control normally send it.                                                                                                                     |
| SET MIN LEVEL                                                                                                                                                                                                                                                 | Refuse if DTR0 is unknown or above the ceiling.                                                                                                                                                                                                           |
| SET SCENE n, SET SYSTEM FAILURE LEVEL                                                                                                                                                                                                                         | Refuse if DTR0 is unknown, or above the ceiling and not 255. Judge a pending temporary colour by the mix rule.                                                                                                                                            |
| SET POWER ON LEVEL                                                                                                                                                                                                                                            | Refuse if DTR0 is unknown, above the ceiling, or 255. Judge a pending temporary colour by the mix rule.                                                                                                                                                   |
| SET FADE TIME, SET FADE RATE, SET EXTENDED FADE TIME                                                                                                                                                                                                          | Allow if DTR0 is known. The shadow records the new fade for the flash limit.                                                                                                                                                                              |
| REMOVE FROM SCENE, ADD TO GROUP, REMOVE FROM GROUP                                                                                                                                                                                                            | Allow. The governor follows the groups the app writes.                                                                                                                                                                                                    |
| STORE ACTUAL LEVEL IN DTR0, and any query that writes a DTR                                                                                                                                                                                                   | Allow. Mark the registers it can write as unknown.                                                                                                                                                                                                        |
| READ MEMORY LOCATION                                                                                                                                                                                                                                          | Allow. Mark DTR0 unknown.                                                                                                                                                                                                                                 |
| Queries                                                                                                                                                                                                                                                       | Allow.                                                                                                                                                                                                                                                    |
| SET TEMPORARY COLOUR TEMPERATURE                                                                                                                                                                                                                              | Allow if DTR0 and DTR1 are known and the gear reports Tc. The shadow holds the pending colour.                                                                                                                                                            |
| SET TEMPORARY RGB DIMLEVEL, SET TEMPORARY WAF DIMLEVEL                                                                                                                                                                                                        | Allow if the registers are known and the gear reports RGBWAF. The shadow holds the pending colour.                                                                                                                                                        |
| SET TEMPORARY RGBWAF CONTROL                                                                                                                                                                                                                                  | Allow channel control only. Refuse the other control types.                                                                                                                                                                                               |
| ACTIVATE, and any level command with a colour pending                                                                                                                                                                                                         | Judge the resulting level and colour together by the mix rule. Refuse if it would pass the ceiling. Flash limit.                                                                                                                                          |
| Tc STEP COOLER, STEP WARMER, COPY REPORT TO TEMPORARY                                                                                                                                                                                                         | Allow when verified.                                                                                                                                                                                                                                      |
| x and y coordinate commands, PRIMARY N commands                                                                                                                                                                                                               | Refuse. The DA5-L is not known to report those colour types, and the simulator has no model for them.                                                                                                                                                     |
| STORE COLOUR TEMPERATURE Tc LIMIT, STORE GEAR FEATURES/STATUS                                                                                                                                                                                                 | Allow with the `expert` unlock, with a read-back.                                                                                                                                                                                                         |
| RESET                                                                                                                                                                                                                                                         | Refuse without the `reset` unlock. With it: warn that the tape will go to full output, send, wait 300 ms, send OFF, then re-apply the safety profile and read it back. Full output lasts 300 ms plus one frame. At most one is allowed in any 10 seconds. |
| INITIALISE, RANDOMISE, the search and programming commands, SET SHORT ADDRESS                                                                                                                                                                                 | Refuse without the `reset` unlock. They mark the inventory stale.                                                                                                                                                                                         |
| SELECT DIMMING CURVE                                                                                                                                                                                                                                          | Refuse without the `expert` unlock. Afterwards the address is unverified until the curve reads back as standard.                                                                                                                                          |
| IDENTIFY DEVICE, the DT6 current protector and fast fade time commands, SET OPERATING MODE, START AUTO CALIBRATION, REFERENCE SYSTEM POWER, ENABLE WRITE MEMORY and memory writes, RESET MEMORY BANK, STORE PRIMARY commands, ASSIGN COLOUR TO LINKED CHANNEL | Refuse always.                                                                                                                                                                                                                                            |
| TERMINATE                                                                                                                                                                                                                                                     | Allow.                                                                                                                                                                                                                                                    |
| A device type command without ENABLE DEVICE TYPE as the frame before it                                                                                                                                                                                       | Refuse. The engine adds ENABLE DEVICE TYPE inside the transaction, so only raw frames can hit this.                                                                                                                                                       |
| A raw frame that does not decode to a supported command                                                                                                                                                                                                       | Refuse.                                                                                                                                                                                                                                                   |

The table is default deny: a command it does not name is refused.

Unlocks: `reset` and `expert`. Each needs a typed confirmation from a person, lasts until the page reloads, shows in the top bar, and can be dropped with `lock`. A script cannot unlock. A command that needs the `reset` or `expert` unlock is accepted only from a line typed at the console or a control in the UI. From a script, sequence, effect, switch or import it is refused even while the unlock is on.

An unverified address accepts DAPC (clamped), OFF, queries, DTR writes and the safety profile's own writes, and nothing else.

## 6. Console language

A line is a command name, then arguments separated by spaces. Double quotes group a string. `#` starts a comment. Names are case-insensitive. History expansion happens before parsing.

### Addresses

| Form             | Meaning                                             |
| ---------------- | --------------------------------------------------- |
| `0` to `63`      | A short address                                     |
| `g0` to `g15`    | A group                                             |
| `all`            | Broadcast                                           |
| `unaddressed`    | Broadcast to gear without a short address           |
| a name           | An alias set on the Devices page, such as `tw`      |
| `0,1` and `0..3` | A list or a range of short addresses, sent in order |

`use <address>` sets a default, after which the address may be left out. `use` alone clears it.

An alias starts with a letter, is not a command name or keyword, and does not match `g` followed by digits, `all` or `unaddressed`.

### Values

`35%` is output. A bare number is an arc level, or a channel level, 0 to 254. `2700K` is kelvin and `370m` is mirek. Times are `300ms`, `2s`, `25min`.

### Friendly commands

| Command                                           | Does                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| `level <addr> <value> [fade <time>]`              | Sets the level, with an optional fade set first                               |
| `off <addr>`, `on <addr>`                         | OFF, and GO TO LAST ACTIVE LEVEL                                              |
| `tc <addr> <temperature> [<value>]`               | Colour temperature, with an optional level in the same fade                   |
| `rgb <addr> <r> <g> <b> [w <n>] [a <n>]`          | Channel levels, or `rgb <addr> #rrggbb`                                       |
| `fade <addr> [<time>]`, `fade <addr> rate <n>`    | Shows or sets the fade. Picks the nearest value the driver has and says which |
| `scene <addr> recall <n>`                         | GO TO SCENE                                                                   |
| `scene <addr> store <n> [<value>]`                | Stores the present or given look in a slot, and reads it back                 |
| `scene <addr> remove <n>`, `scene <addr> list`    | Removes a slot, or lists all 16                                               |
| `group <addr> add <n>`, `group <addr> remove <n>` | Group membership                                                              |
| `query <addr> [<what>]`                           | One value, or a summary of the device                                         |
| `devices`, `scan`                                 | Lists the inventory, or rebuilds it                                           |
| `profile [<addr>]`                                | Shows the safety profile's state, and `profile apply` writes it again         |
| `cap [<value>]`                                   | Shows or sets the ceiling. Raising asks for confirmation                      |
| `target [sim \| hw \| both]`                      | Shows or sets the output target                                               |
| `trace [on \| off]`                               | Shows every frame in the console as it is sent                                |
| `panic`, `resume`                                 | Panic, and release of the latch                                               |
| `unlock <name>`, `lock [<name>]`                  | Session unlocks                                                               |
| `run <script>`, `scripts`                         | Runs a script, or lists them                                                  |
| `history [-c]`, `clear`                           | History, and clearing the screen                                              |
| `help [<topic>]`, `help -k <word>`                | Help for a command of either kind or a topic, or a word looked up in all help |
| `explain <line>`                                  | What a line would send, as commands and frames. It sends nothing              |
| `manual [<page>]`                                 | Opens the manual, at a page named by its file, its title or part of its title |
| `echo <text>`, `wait <time>`                      | As in scripts                                                                 |

With tape B in 5C, these commands take address 1 as the one light (R14.7). `scene 1 store` and `scene 1 list` go through its five outputs one at a time, and `devices` lists it once with their addresses.

### DALI commands

Every supported command is available under python-dali's class name in kebab case: `dapc 0 128`, `recall-max-level 0`, `dtr0 220`, `set-max-level 0`, `query-actual-level 0`, `go-to-scene 0 3`, `set-temporary-colour-temperature 0`, `activate 0`. Device type commands get their ENABLE DEVICE TYPE frame added, and send-twice commands are sent twice. Both show in the trace.

Every device type command also answers to its name with a `dt6-` or `dt8-` prefix. `query-operating-mode` names a general command and a DT6 one: the bare name is the general command, and `dt6-query-operating-mode` the other. `query-extended-version-number` names a DT6 and a DT8 command and no general one, so the bare name is refused and the console asks for `dt6-` or `dt8-`. `set-temporary-colour-temperature-tc` is kept as another name for `set-temporary-colour-temperature` (ADR 0014).

`raw <hex> <hex> [x2]` sends one 16-bit frame as given. It is judged like any other frame. A send-twice command is always sent twice, and the console says so. `x2` is accepted only on a send-twice command, and refused on any other frame. A RESET, by its DALI name or as `raw`, goes to one short address at a time and runs the full RESET sequence in section 5: RESET, OFF 350 ms later, then the safety profile written and verified again. The console says first that the driver goes to full output for about 0.3 s (ADR 0015).

A step the governor holds with a retry time waits for it, up to 10 s, and prints `waiting` with the time and the reason. Ctrl-C ends the wait. Any other refusal ends the line.

### Help and explain

ADR 0023 has the reasons.

`help` alone lists the console's commands. `help <name>` explains one of them, a topic (`keys`, `addresses`, `values`, `dali`, `hardware`, `scripts`), or any DALI command by a name the console accepts. For a DALI command it gives the syntax, the name in the standard and its part, what the command does, its frame and reply, the registers it reads or sets, whether it is sent twice, what the governor does with it, the console's own command for the same job where there is one, and an example with its frames. `help dali` lists every DALI command by group. `help -k <word>` lists the topics and commands whose name or text has the word, 30 at most.

What a DALI command does is written in the app's own words from the public sources in `docs/research/dali.md`, not taken from IEC 62386. Where those sources do not describe a command, help says so. The rest of an entry is built from the command table and the governor's rule table.

`explain <line>` prints what the line would send, and sends nothing. Each row is the console line that sends one DALI command, its frames in hex, and its name in the standard. `x2` marks a command sent twice, and ENABLE DEVICE TYPE is shown where it is added. The last lines give the number of commands and frames, and say that the governor judges a line when it is sent. `explain` covers `level`, `off`, `on`, `tc`, `rgb`, `fade`, `scene`, `group`, `query`, `raw` and any DALI command by name. For any other command it says that it does not cover it. It reads the target and what the app knows of the driver, as the line would, so it can differ between the simulator and hardware. It does not ask the governor. It does say when a DAPC is above the ceiling and would be clamped. A script may not use `explain`.

### Replies

A query prints the decoded meaning and the raw byte, for example `actual level 170 (10.1%) [0xAA]`. No reply prints `no reply`. A collision prints `framing error (more than one device answered?)`. A transport fault prints `fault:`, never "no reply". A refusal prints `refused:` and the reason. A step stopped by panic or Ctrl-C prints `stopped:`.

## 7. Script format

```
script     = { line }
line       = [ statement ] [ comment ] newline
comment    = "#" text
statement  = command | wait | pause | echo | repeat | end
wait       = "wait" time
pause      = "pause" [ string ]
echo       = "echo" string
repeat     = "repeat" count        ; count is 1 to 1000
end        = "end"
command    = any console command except those listed below
```

Not allowed in a script: `unlock`, `lock`, `target`, `run`, `history`, `clear`, `use`, `resume`, `scripts`, `explain`, `manual`, and `cap` with a value above the present ceiling, which is refused when the step runs. Limits are in ADR 0007. Each step is echoed with its line number before it runs. `pause` is not echoed: it shows its message and waits for Enter. A refused step stops the script and reports the line. A script runs from the store or the built-ins, never from unsaved text in the editor. The built-in `first-light` follows `tools/first_light.py` step for step, using `level` and `tc` and `rgb` so every level is clamped.

## 8. Workspace file

JSON, at most 2 MB, with these top-level keys and no others:

| Key           | Content                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `format`      | `"enlighten-workspace"`                                                                                                                          |
| `version`     | An integer. Files newer than the app are refused. Older files are migrated                                                                       |
| `ceiling`     | An arc level, 1 to 254. Applied only if lower than the present ceiling                                                                           |
| `tapeB`       | Tape B's light type as `lightType` (C5 or 5C), and as `order` what each of its five addresses lights in 5C: R, G, B, WW and CW, once each        |
| `tapeBPwm`    | The note of tape B's PWM frequency: F1, F2, F4, F8 or FA. Left out when none is noted                                                            |
| `preferences` | History length, the leading-space rule, verify mode, reduced motion override, and the visualiser's exposure, white balance and false-colour view |
| `devices`     | Up to 64: address, alias, the simulator profile settings, and the light type of a simulated driver beyond the bench's two                        |
| `looks`       | Up to 200: name, level, colour, fade                                                                                                             |
| `slots`       | Per address, which look is in which of the 16 slots                                                                                              |
| `sequences`   | Up to 100: name and up to 500 steps                                                                                                              |
| `effects`     | Up to 100: type and parameters                                                                                                                   |
| `scripts`     | Up to 100: name and text, each within the script limits                                                                                          |
| `hallway`     | Dimensions, end walls, materials                                                                                                                 |
| `mounts`      | Up to 6: side, kind, height, direction, tape type, density, diffuser, depth, length, address                                                     |
| `links`       | Up to 6: mounts kept alike, as a mirrored pair or as the two halves of a reveal lit both ways                                                    |
| `compare`     | Set-up B of the A/B view, as `hallway`, `mounts` and `links`. Written only when it differs from set-up A                                         |
| `plates`      | Up to 8: provider preset, buttons, mapping, timers                                                                                               |

Names are at most 60 characters. Numbers have ranges. Enumerations are closed. Validation follows ADR 0009. An import replaces the library and set-up after a confirmation that lists what will change. It runs nothing, and writes no design to a driver. Three things in a file can reach the lights. A lower ceiling is applied as the ceiling control applies it (R6.2), which writes MAX LEVEL through the governor. A change to the simulated drivers is made as on the Devices page. Tape B's light type is set as on the Devices page (R14.3), which with hardware connected starts the check of R14.5. Imported preferences cannot turn off verify mode or override reduced motion: those two apply only when they make the app more careful. Simulator profile settings in `devices` apply to the simulated bench only (R1.6).

Version 1, from Stage 5, carries `format`, `version`, `ceiling`, `preferences` (the playground's Live or Commit mode, and reduced motion) and `devices` (address, alias, how the simulated unit presents colour, and its settings). Version 2, from Stage 6, adds `scripts`, and `preferences` gains the history length, the leading-space rule and verify mode. A version 1 file migrates to version 2. Version 3, from Stage 8, adds `hallway`, `mounts`, `links` and `compare`, and `preferences` gains the visualiser's view settings. Older files migrate to version 3. The store checks only the shape of the set-up keys. The light core checks them in full before the confirmation is shown, and a set-up that fails is refused with its reason (ADR 0018). Version 4, from Stage 9, adds `looks`, `slots`, `sequences` and `effects`, and a device may carry `simulated`, the light type of a simulated driver beyond the bench's two. Older files migrate to version 4. A file written at version 4 lists the simulated drivers there are, so importing it adds and removes them to match. An older file says nothing about them. Each of `looks`, `slots`, `sequences` and `effects` in a file takes the place of the stored one. The store checks only that each is a list of a sensible length, and `src/design/stored.ts` checks them in full before the confirmation is shown (ADR 0020). An import writes none of them to a driver and runs none of them. Version 5, from Stage 10, adds `plates`. Version 6, from Stage 12b, adds `tapeB` and `tapeBPwm`, and a file without them leaves both as they are. The preferences kept in the browser have a version of their own, 5 from Stage 12b. Older ones load with tape B in C5, its outputs in the default order and no PWM note (ADR 0029). Each later key arrives with the stage that builds its feature, a new version and a migration. Until then a file that carries one is refused, naming the key (ADR 0013, ADR 0014).

## 9. Server protocol

One WebSocket at `/bus`. Binary messages only. Every message starts with a type byte. A message of the wrong length or an unknown type closes the connection.

Client to server:

| Type | Name  | Body                                                                                      |
| ---- | ----- | ----------------------------------------------------------------------------------------- |
| 0x01 | HELLO | Protocol version (1 byte), token (32 bytes). Must be the first message, within 1 second   |
| 0x02 | SEND  | Sequence (2 bytes), flags (1 byte: bit 0 expect reply, bit 1 send twice), frame (2 bytes) |
| 0x03 | PING  | None. Sent every second                                                                   |
| 0x04 | PANIC | None. The server drops everything queued, then sends TERMINATE and broadcast OFF          |

Server to client:

| Type | Name    | Body                                                                                                                  |
| ---- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| 0x81 | WELCOME | Protocol version, hasseb firmware major and minor, whether a hasseb is attached, and a fresh session token (32 bytes) |
| 0x82 | RESULT  | Sequence (2 bytes), status (1 byte), data (1 byte)                                                                    |
| 0x83 | DEVICE  | 1 when the hasseb is attached, 0 when it is not                                                                       |
| 0x84 | STOPPED | TERMINATE's status, then OFF's status (RESULT status codes). Sent after every stop while the client is connected      |
| 0x8F | CLOSE   | A reason code, then the server closes                                                                                 |

Encoding: integers are big-endian. Message lengths are HELLO 34, SEND 6, PING 1, PANIC 1, WELCOME 37, RESULT 5, DEVICE 2, STOPPED 3 and CLOSE 2 bytes. The protocol version is 1. The client picks the SEND sequence (0 to 65535, wrapping) and RESULT echoes it. RESULT data is 0 unless the status is 2. A SEND with any flag bit but bits 0 and 1 set is a protocol error. The token is 32 random bytes: the printed URL carries it as 64 lowercase hex characters, and HELLO and WELCOME carry the raw bytes. WELCOME gives firmware 0.0 when no hasseb is attached.

CLOSE reasons: 1 silence for 3 seconds, 2 protocol error (wrong length, unknown type, bad flags, wrong version, a second HELLO), 3 the server is stopping, 4 not authorised (a bad or reused token, or no HELLO within 1 second), 5 another client holds the session.

RESULT status: 0 sent with no reply expected, 1 no reply from gear, 2 reply (data is the byte), 3 framing error, 4 the hasseb did not answer in time, 5 refused (flags did not match the server's own decoding, or the frame is not a known command), 6 dropped (queued when a stop happened, and not sent).

The server sends one frame at a time and waits for its report or a timeout before the next. It accepts at most 8 queued SEND messages and refuses more. The hasseb timeout is 0.4 s for a frame and 0.7 s for a send-twice frame, and every frame asks the hasseb for a report (ADR 0026).

The stop is the same in every case: drop the queue, answering each queued SEND with status 6, let the frame already on the hasseb finish (its report or the timeout) so frames stay in order, then send TERMINATE and broadcast OFF, then STOPPED. After a PANIC the session stays open. It happens on PANIC, on close, on 3 seconds without a message, and on exit (SIGINT, SIGTERM and SIGHUP). After a stop for silence the server sends CLOSE with the reason and closes. The app keeps sending PING while it is latched after panic.

The token in the printed URL works once. WELCOME carries a fresh token for reconnects in the same page, held in the bus worker's memory, and the server refuses the URL token from then on. A reload needs the server's URL printed again, which the server does on request from its terminal.

Only a connection that has passed HELLO holds the one client slot. A missing or `null` Origin is refused. HTTP serves GET only. A request with a `Service-Worker` header gets 404 and `Clear-Site-Data: "storage"`. The app registers no service worker, so such a request means a foreign one is on the origin. WebSocket compression is off and the maximum message size is 64 bytes. To decode device type commands for the flags check, the server keeps the previous frame it sent.

## 10. Switch behaviour

The app plays the application controller. Each button runs the part 301 event machine on the engine's clock: pressed, released, short press, double press, long press start, repeat and stop, stuck and free. Timer defaults: short 500 ms, double off, repeat 160 ms, stuck 20 s. Timers and the event filter are settings on each plate.

| Preset                 | Plates          | Behaviour                                                                                                                   |
| ---------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| zencontrol             | 1, 2, 4 buttons | The button types in `docs/research/switchgear.md` section 3: dimmer, memory dimmer, up, down, tunable white, custom, action |
| Generic DALI-2 coupler | 1, 2, 4 buttons | One-button dimming as in section 6 of the research, with the hold direction rule as a setting                               |
| KNX through a gateway  | 1, 2, 4 buttons | Basalte Sentido and Gira layouts as examples, labelled as KNX plates that reach DALI through a gateway                      |

Timer limits: short 20 to 5100 ms, double 0 to 2000 ms, repeat 100 to 2000 ms in steps of 20, stuck 5 to 255 s, minimum pulse 40 ms by default. The default filter is 0xF4. A hold's repeats follow the repeat timer and stop on release, stuck, Panic, a latch or a change of target. Each event and action prints in the console, and the frames carry the source `switch`. See ADR 0021.

A mapping ties each event on each button to an action: toggle, recall a look or slot, dim up or down while held, warmer or cooler while held, run a sequence, start or stop an effect. Actions are indirect level commands, so a plate bound to an unverified address does nothing and says why. Each plate has LED feedback modes from the research: off, on when the target is on, on when it is off, always on.

## 11. Traceability

Test IDs are defined in `docs/TEST_PLAN.md`.

| Requirement | Spec items                  | Tests                                                                                                                                                  |
| ----------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1          | R1.1 to R1.8, D1 to D3      | U-sim, U-bus, U-engine, P-sched, E-modes, E-server, H                                                                                                  |
| R2          | R2.1 to R2.4                | E-csp, U-headers, L-sinks, P-validator, E-import                                                                                                       |
| R3          | R3.1, R3.2                  | E-csp, E-server, U-server                                                                                                                              |
| R4          | R4.1 to R4.3, R13 items     | U-design, U-engine, P-rate, P-effect, E-effects                                                                                                        |
| R5          | R5.1 to R5.6                | U-design, U-engine, P-plan, E-looks, E-sequence, E-import                                                                                              |
| R6          | R6.1 to R6.6, section 5     | U-safety, P-ceiling, P-five, M-safety, E-ceiling, H                                                                                                    |
| R7          | R7.1 to R7.6, section 6     | U-console, P-history, E-console, E-keys                                                                                                                |
| R8          | R8.1                        | U-store, E-shell                                                                                                                                       |
| R9          | R9.1 to R9.3, section 7     | U-script, P-parser, E-script                                                                                                                           |
| R10         | R10.1 to R10.5              | U-light, U-colour, P-light, G-light, E-visualiser, E-modes, V-hallway, Perf-frame, Perf-solve                                                          |
| R11         | R11.1 to R11.4              | U-light, P-light, V-hallway, E-visualiser                                                                                                              |
| R12         | R12.1, R12.2                | U-light, V-hallway, E-ab                                                                                                                               |
| R13         | R13.1 to R13.7, section 4.1 | E-playground, U-engine                                                                                                                                 |
| R14         | R14.1 to R14.11             | U-sim, U-light, U-engine, U-design, U-safety, U-store, U-server, P-five, P-plan, P-effect, E-playground, E-visualiser, E-modes, E-devices, E-tape-b, H |
| R15         | R15.1, R15.2                | U-light, P-light, V-hallway, E-visualiser                                                                                                              |
| R16         | R16.1 to R16.3, section 10  | U-switch, E-switch                                                                                                                                     |
| S1          | S1.1 to S1.4                | U-safety, U-sim, E-modes, H                                                                                                                            |
| S2          | S2.1 to S2.4, section 5     | L-boundary, U-safety, P-ceiling, P-dtr, G-frames, M-safety                                                                                             |
| S3          | S3.1 to S3.11               | U-safety, P-rate, M-safety, E-playground                                                                                                               |
| S4          | S4.1 to S4.6                | U-safety, P-panic, E-panic, U-server, H                                                                                                                |
| S5          | S5.1 to S5.4                | U-engine, P-plan, E-hidden, the hidden-tab check by hand                                                                                               |
| S6          | S6.1 to S6.3                | E-a11y, V-ui                                                                                                                                           |
