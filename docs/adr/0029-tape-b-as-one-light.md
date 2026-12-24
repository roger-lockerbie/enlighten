# ADR 0029: tape B is one light in C5 and in 5C

Status: accepted. The owner approved the plan on 2026-12-24.

Date: 2026-12-24

## Context

Driver B can be set to two light types that matter to the bench, with the buttons on its case:

- **C5** is one short address with device types 6 and 8. It lights its two whites or its three colours, never both (ADR 0025).
- **5C** is five short addresses in a row, each a plain dimmer of device type 6 with no colour commands. White and colour can be lit together.

The bench has to compare them: whether an effect that works in C5 still works in 5C, and whether white blended with colour gives pastels that please more than C5's colours. That needs the same looks, sequences and effects to play in both, with one setting changed and nothing designed again.

DALI cannot help with the change itself. No manual and no published memory bank gives a way to set the light type or the PWM frequency over the bus, or to read the frequency (`docs/research/da5-l.md`). A change of light type resets the driver: it loses its address, comes on at full and forgets its safety profile.

## Decision

### One setting

`tapeB` in the preferences holds the light type and which output each address lights. It is a workspace item too. On the simulator it changes the simulated driver. On hardware it starts the check below. The PWM frequency is a note kept beside it, set by hand, and the page says the app cannot check it.

The output order is a setting because no manual gives it. It starts as red, green, blue, warm white, cool white, which is the order printed on the driver, until the bench confirms it.

### One light at one address

Tape B is address 1 everywhere in the app, in both light types. Saved looks, sequences, effects, mounts and names use that address and need no change. In 5C the engine folds the five outputs into one device and one light, and turns a level and a colour into five levels (`src/design/fitting.ts`, `src/engine/five.ts`).

- An output gives the level's light times its channel's share, as the driver does in C5. A colour temperature shares the light between the two whites with the total held.
- White and colour together use the RGBWAF colour that designs could hold already: W is the warm white and A is the cool white.
- Many lights give the same five levels, so the engine remembers the light last asked for and shows it while the levels still match. When something else changes the levels, such as a scene or a raw frame, the light is worked out from them, and that is the one ON brings back. Outputs that have all moved by as many levels hold the same mix, so the colour is kept exactly through a dim.
- A step up or down moves the light, not each output. While the outputs move together it is one frame to the group. Near the bottom and at the ceiling the five levels are sent, so the colour comes back on the way up.
- Only the outputs that change are sent, and the ones that rise go first, so the light does not dip on the way. It is brighter on the way instead, and the flash limit counts that (ADR 0028).
- A colour slider that is moving sends its steps in a DAPC sequence where the bus is fast enough, as the level slider does. The outputs then fade together over 200 ms, one up as the other goes down, and there is no bright moment. A single choice goes as it is, and so does any colour while a fade is set, because a sequence takes 200 ms whatever the fade. Through the hasseb a sequence does not fit in its 200 ms.
- When the flash limit would hold a colour with the outputs that rise first, it is sent with the outputs that fall first. The light then goes on down as the change before ended, which makes fewer turns. Sliders, Apply, sequences and the plan check do this. The other order is tried at once, in the same place in the queue, and the governor judges the order that goes out. Commands a person writes go in their own order.

DALI commands typed by name or as raw frames still go to the address they name. That is how each output can be reached alone.

### What C5 does with white and colour together

- Whites alone become a colour temperature.
- Colour alone is unchanged.
- Both together become the nearest colour with red, green and blue alone. The white is counted as equal parts of the three, which is an estimate. The app says the look is shown differently, wherever it plays.

A look saved before this stage with its white sliders above zero did nothing with them in C5. In 5C it lights the whites.

### The check

The app asks addresses 1 to 5 what they are when it connects, when a scan is asked for, when the setting changes and when "Check again" is pressed. It only reads, and takes 2 to 4 s.

- Address 1 with a colour temperature and channels is C5. Addresses 1 to 5 with device type 6 alone, giving their places 0 to 4 in memory bank 0 location 0x1A, are 5C.
- A silent address is asked three times before it counts as empty. If a reply stays lost, the answer is "not known" and never "different".
- When the setting changes with hardware connected, the real tape is switched off and held at once, and looked at when no scan is running.
- While the driver and the setting differ, `governor.holdAddresses` lets nothing but OFF reach tape B, and the page gives the button steps.
- Once they agree, the app sends OFF while tape B is still held, then lets it go, reads the driver and writes the safety profile to every address it has. A light that a person sets after that is left on.
- A check that is stopped or loses a reply changes nothing. What was held stays held, and Resume after a panic runs the check again.
- A driver that is left alone and lit is switched off, at every address it has or with none.

### Groups and scenes

The app keeps the five outputs in group 15 and reads that back. The group carries OFF, a fade time, a level that is the same on all five, and the recall of a stored look: one GO TO SCENE changes all five in one frame. If the group does not read back, or another driver is in it, single addresses are used. Effects send levels, so they do not wear the driver's scene memory.

### The governor

The five outputs are one light to the flash limit and to the ceiling (ADR 0028). Five outputs that take turns count as one light that flashes. A mix that adds up to more than the ceiling is lowered as a whole, with its colour kept.

### Long colour fades

A DALI fade moves each output along the dimming curve, so a fade from red to blue passes through about 6% of the light half way. The planner adds a point half way to a colour fade of 4 s or longer on tape B in 5C. The bench compares the two.

### What is refused

- 5C while a simulated extra driver is at 2 to 5, and an extra there while tape B is in 5C. The reason names the driver to move.
- Commissioning while tape B is set to 5C. It could give the five outputs addresses that are not in a row. The buttons do that job.

## Considered

- **Five separate lights in the app.** Every design would need a second version, which is what the stage set out to avoid.
- **Working out the light type from the scan alone, with no setting.** The simulator needs to be told, and a driver that was changed by accident would be taken as meant.
- **The outputs that fall first, always.** The light would dip at every change in place of getting brighter. It gains nothing where the limit does not hold the change.
- **Storing every step of an effect as a scene.** One frame a step in place of up to five. It would write to the driver's memory many times a minute, and there are 16 slots.

## Consequences

- On hardware a colour in 5C is up to five frames, about 0.8 s at the hasseb's pace. The Effects page shows the share of the bus. Effects and Sequences both show the lag, and warn when a plan asks for more frames than the bus carries.
- A "no change" colour left waiting in the driver would take tape B back to the side that was lit before, at the first level after a stored look was recalled. The app activates it after a slot write and after the safety profile, which clears it.
- Preferences are version 5 and workspace files version 6. Older ones load with tape B in C5.
- `docs/BENCH_SESSION_3.md` tries all of this on the driver. Until then the output order, the group and scene recall on five outputs, and how the change of light type looks to the app are untried on hardware.
