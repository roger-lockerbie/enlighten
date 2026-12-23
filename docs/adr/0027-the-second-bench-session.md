# ADR 0027: what the second bench session changed

Status: accepted

Date: 2026-12-23

## Context

The second bench session (2026-12-23, `docs/BENCH_SESSION_2.md`) tried the first session's fixes on the real drivers and measured what the first one left open. The measurements are in `docs/research/da5-l.md`. Several differ from what the simulator and the app assumed:

- Both drivers dim below the manual's 1%. Level 43 is visibly dimmer than level 85, and one channel alone is lit at level 1.
- A colour load of "no change" (a colour temperature of 65535, or every RGB level at 255) followed by ACTIVATE switches driver B between its whites and its colours. The side it goes to comes back as it last was.
- A lost bus, with "no change" stored as the failure colour, takes a tape lit by its colours to its whites at the same level.
- A scene keeps a colour only when the colour is handed over as the temporary colour directly before SET SCENE. The colour that is lit is not what is stored.
- A driver left at factory settings (after a change of light type) is lit at full when the app connects.
- The server ended with a segmentation fault on Ctrl-C at both sessions, after the lights were off.

## Decision

### The simulator

- The defaults take the measured values: physical minimum 1, fast fade minimum 1, RGBWAF control 192. This is the owner's decision of 2026-12-23 on S12-E10.
- A new profile setting, `maskedLoad`, says what a colour load of "no change" and ACTIVATE does on gear with both sides. Its default is the measured one: the gear goes to the side that was loaded. The other reading, where nothing changes, stays as the alternative.
- `maskedTcStored` defaults to the measured reading: a stored colour temperature of 65535 takes lit colours to the whites.
- QUERY COLOUR STATUS names the side of a colour that is loaded and not yet activated, as measured. `colourStatusNames` holds the other reading.
- A WAF load reaches no channel of gear with three channels, so it changes nothing, from the whites or the colours.
- A new setting, `temporaryAfterStore`, says whether SET SCENE, SET POWER ON LEVEL and SET SYSTEM FAILURE LEVEL use the temporary colour up. The default is the standard's reading, that they do not. The first bench day points the other way (S12-D2), and it is on the list for the next session.
- PWM quantising stays off by default. About 750 steps fits what was seen at 16 kHz, and is offered as the alternative. It is a fit and not a count, and quantising the output changes what the rate guard measures, so making it the default would need its own property tests.

### The governor

- Nothing changes. On hardware every ACTIVATE was already its own hard step, which covers a masked load. A test shows it, and the property generators now send masked loads to driver B.
- The refusal of a level after SET SCENE with a colour loaded stays. Whether SET SCENE clears the temporary colour was not measured.

### The console

- `scene store` reads which side is lit and its colour, loads that as the temporary colour, stores the scene, reads the level back, and ends with ACTIVATE. The ACTIVATE leaves nothing waiting in the gear, and it is the colour already lit, so nothing moves.
- It refuses where the lit colour cannot be read for sure: a colour may be loaded and not activated (the status would name the wrong side), a fade is running (the hand-over would stop it), the status names both sides or neither, or a channel reports no level.
- On hardware the closing ACTIVATE is a change of colour to the governor. It counts as a hard step, and it is refused while the driver has a fade set. `fade <addr> 0` first.

### The Looks page and the safety profile

- On gear with whites and colours, a "no change" of one side takes the gear to that side. A slot write and the safety profile now ask which side is lit, and the "no change" they leave loaded is of that side, so the next level command does not change sides.
- A look with no colour, written to such gear, keeps the side that was lit when it was written.

### The engine and the server

- On a new hardware connection, each driver is asked its level straight after its safety profile is written, and sent OFF if it is lit. A new connection starts from nothing, so this includes a tape this app lit before a change of target to Simulator and back. A scan asked for later never does it.
- With a real hasseb the server ends the process once its stop is done, without Python's teardown, whatever ended the run. An error is printed first, and a terminal that has gone does not stop the shutdown. Closing the device on its own thread (ADR 0026) did not stop the crash. The crash needs the hasseb to reproduce, so this is untried.

## Consequences

- Tests of a ceiling set below the floor keep a bench whose floor is arc 85, since the measured floor is below any ceiling.
- The recorded example for S9-P1 is replayed on the bench it was recorded on, with the floor at 85.
- A saved workspace that set none of the changed settings picks up the new defaults.
- A fade up from off now starts from arc 1 in the simulator. That is a larger swing than from 85, and the rate guard counts it so.
- Still open, for the next time the bench is on (`docs/TEST_PLAN.md` part 9): why a look written from the Looks page lost its colour, one colour hand-over in five that did not take, and whether the server's exit is clean.
- Allowing fades on hardware is a later change, with its own ADR and property tests. The measurements support it: level, colour temperature and RGB fades run as the standard says, and a change of side is always a jump.
