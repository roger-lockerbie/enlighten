# Skydance DA5-L

Research for Stage 1, read on 13 and 14 November 2026. Everything here comes from the two manual revisions, the DALI Alliance product database, Skydance's site and sibling manuals. Nothing has been measured yet. Where a fact is not published it is listed under "Unknowns" with the query or measurement that settles it.

## Sources

| Key   | Source                                                                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M102  | User Manual Ver 1.0.2, dated 2026.7, as hosted by Linear Lux: https://linearlux.com.au/wp-content/uploads/2026/09/LL-SD-DA5-L.pdf                      |
| M100  | User Manual Ver 1.0.0, dated 2023.12: https://superlightingled.com/PDF/SKYDANCE/5-Channel-Constant-Voltage-DT6-DT8-DALI-Dimer-for-LED-Strip-DA5-L.pdf  |
| DiiA  | DALI Alliance product database, product 8778: https://www.dali-alliance.org/products/8778/da5-l                                                        |
| SKY   | Skydance product page: https://www.iskydance.com/index.php?c=product_show&a=index&id=2350 and its manual link, which serves the same Ver 1.0.2 as M102 |
| DA4-L | Manual of the 4 channel sibling, Ver 2.0.2, 2026.10: https://www.iskydance.com/en/product/manual/id/492/index/0.html/DA4-L.pdf                         |
| DP4   | Manual of the DP4 DALI and DMX decoder: https://www.iskydance.com/en/product/manual/id/496/index/0.html/DP4.pdf                                        |
| LN    | Manual of the LN-150-24-2DA DT8 driver: https://www.iskydance.com/en/product/manual/id/520/index/0.html/m.pdf                                          |
| HL    | A UK reseller's description: https://hiline-lighting.co.uk/gb/dali-controllers/1109-DA5-L-dali-5ch-controller-5060440718229.html                       |

The Linear Lux PDF is Skydance's own Ver 1.0.2 manual with no rebranding, and the DALI Alliance listing links to the same Skydance product page. The product Linear Lux sells as LL-SD-DA5-L is the certified DA5-L by name and manual. Whether the bench units carry the certified firmware is not known until they are read.

## What is confirmed

### Certification (DiiA)

- Certified DALI-2. Parts 101, 102, 207 and 209, each at version 2.0. Hardware version 1.0, firmware version 2.0. GTIN 6975617411324.
- Bus current consumption: 2 mA.
- Product properties ticked: control gear, LED drivers (part 207), colour control (part 209).
- Colour types: **RGBWAF is ticked. Tc is not ticked. xy is not ticked.**
- "Time to first light under 500 ms" is not ticked.
- No certification date is shown.

### Electrical (M102, same in M100 unless noted)

- Input 12 to 48 V DC. Five constant-voltage outputs, 4 A each at 12 or 24 V and 3 A each at 36 or 48 V. 480 W at 24 V.
- PWM frequency "1000/2000/4000/8000/16000Hz selectable", shown in that order as F1, F2, F4, F8 and FA. The bench uses FA.
- Dimming range: "1 -100%". The technical table says 1%, not 0.1%. The push-dim text repeats "dimming range 1%-100%".
- Dimming curve: "Logarithmic", and "standard DALI logarithmic dimming curve".
- Inputs: DALI and Push Dim. The DALI terminals are not polarised.
- Protection against overload, short circuit and reverse connection, with automatic recovery.

### Light types

Set from the two buttons (hold both for 2 s). On the bench units (owner, 2026-12-23): holding both buttons for about two seconds shows the light type, and up or down changes it. Pressing both again shows the PWM frequency, and up or down changes it. A single button press at rest enters the address setting. A change is stored by leaving the buttons alone until the display returns to the address. Changing the PWM frequency kept the stored DALI settings (MAX LEVEL read the same before and after). Nothing in either manual suggests the light type or the PWM frequency can be changed over DALI. A second search is under the second bench session.

| Code | Manual name            | Manual's DALI term | Addresses                                |
| ---- | ---------------------- | ------------------ | ---------------------------------------- |
| C1   | Single color           | DT6 dimming        | 1 (five channels dim together)           |
| C2   | Color Temperature      | DT8-TC             | 1 (per M100; M102 does not say per type) |
| C3   | RGB                    | DT8-RGB            | 1                                        |
| C4   | RGBW                   | DT8-RGBW           | 1                                        |
| C5   | RGB+CCT                | DT8-RGB+CCT        | 1                                        |
| 5C   | 5 channel single color | DT6                | 5 (M102 only: "5 channel independent")   |

M100 says "1 DALI address" for the product and lists five light types. M102 adds the sixth type, 5C, which takes five addresses. A unit with older firmware may have no 5C mode. The brief's statement that the DA5-L uses one address in every type is true for C1 to C5 and false for 5C.

The label on the unit gives the C5 terminal order as R, G, B, WW, CW. In C2 the label shows a repeating CW and WW pattern across the five terminals, and the wiring diagrams show two dual-colour strips. The exact C2 terminal order could not be read with certainty from the artwork.

### Addressing and display

- "by factory defaults, no DALI address is assigned for the dimmer, and digital displays FF" (M102).
- The address can be set from the buttons, from 00 to 63, or back to FF.
- The display shows "AU" while a DALI master assigns an address.

## The three accounts of how the colour modes appear on the bus

This is the main finding. Three sources disagree.

1. **The manual** calls C2 "DT8-TC" and gives no colour type for C3, C4 or C5.
2. **The DALI Alliance listing** ticks RGBWAF only. Tc and xy are not ticked.
3. **A reseller (HL)** says C2 uses Tc, C3 and C4 use xy, and C5 uses xy with Tc beside it. This reads as marketing copy and contradicts the certification record, so it carries the least weight.

Readings that fit the first two:

- The certification test ran in one light type, most likely C5 as RGBWAF, and the Tc behaviour of C2 exists but was not part of the listing. In that case C5's two whites are probably the W and A channels (what `tools/first_light.py` assumes), and C2 probably answers Tc commands.
- Or C2 is RGBWAF with two channels linked, and the "TC" in the manual is loose wording. In that case `SetDT8ColourValueTc` in `tools/first_light.py` steps 5 and 6 would do nothing on driver A.

Neither can be ruled out from documents. The sibling DA4-L manual says of its C-2 type "DT8-TC dimming, the dimmer occupy 1 DALI address, CH1 and CH3 synchronized output WW (warm white), CH2 and CH4 synchronized output CW (cool white)", which supports the first reading for C2 but is not evidence about the DA5-L itself.

Consequence for the build: the simulator's DA5-L profile must offer both presentations for C2 as well as for C5, not for C5 alone as the brief says. The first-light script and the app's playground need a path that works if driver A turns out to be RGBWAF only.

## What the sibling manuals suggest

These are confirmed for the sibling and only indicative for the DA5-L.

- **Default PWM frequency is probably 2 kHz.** DA4-L: "1K/2K(default)/4K/8K/16KHz". The DA1, DA4-D, DA4-T and DA4-WPS manuals say the same. The DA5-L manual states no default.
- **Higher PWM frequency has a cost.** DA4-L: "Higher PWM frequency, will cause lower output current, higher power noise, but more suitable for camera (No flickers for video)."
- **A button factory reset exists on the DA4-L** ("Long press both buttons for 2s, restore factory default parameter, display RES"). On the DA5-L the same gesture enters light type setting, and the DA5-L manual lists no factory reset. Do not assume it has one.
- **5C addressing is probably consecutive.** DA4-L in its 4CH type: "CH1 will be DALI address A, CH2 will be DALI address A+1".
- **Skydance DT8 Tc firmware can have configurable Tc limits and a linear curve.** The DP4's menu shows "DimCurve: Log", "MaxLevel: 254", "MinLevel: 1", power-on level 254 in its DT8 mode, a warmest limit settable from 1000 K to 4000 K and a coolest limit from 5000 K to 8000 K. The LN-150-24-2DA manual says "The default is a logarithmic dimming curve, if you need a linear dimming curve, you can change it through the DALI configuration tool." Whether the DA5-L accepts the same over DALI is not known.
- **Other Skydance drivers reach 0.1%.** The LN-150-24-2DA and the DP4's push dim claim 0.1 to 100%. The DA5-L claims 1 to 100%.

## The 1% floor

The manual's dimming range starts at 1%. On the standard logarithmic curve, 1% output is arc level 85 or 86 (level = 1 + 253 × log10(output% ÷ 0.1) ÷ 3, see `dali.md`). If the driver reports that as its PHYSICAL MINIMUM, then:

- Arc levels 1 to 84 do not exist on this driver. A DAPC to any of them gives the minimum level.
- The dimmest the bench can go is about 1% of each tape's full output. For night lighting that is a real limit: 1% of an 18 W/m tunable-white tape in a hallway is still a visible amount of light (see `optics.md` for the lux estimate).
- A slow fade from off starts with a jump from nothing to 1%.

This is an inference from one line of a table, and the certified product may report a lower physical minimum. It is the first thing to read on hardware day. If it holds, the options are a different driver for night scenes, a lower-output tape, or a denser diffuser, and that is a decision for the owner, so it is repeated in `SUMMARY.md`.

## PWM steps at 16 kHz

Neither manual gives a PWM resolution. The question matters because the lowest arc levels are close together in output: on the logarithmic curve each step is about 2.8%, so level 86 is about 1.02% and level 85 about 0.99%. That step is about 1 part in 3,700 of full output. At 16 kHz one period is 62.5 µs, so showing it needs about 17 ns of timer resolution, which means a timer clock of about 60 MHz or more. A cheaper design would have fewer steps at FA than at F1, and slow fades at the bottom would move in visible jumps.

A 1% floor would be one way a designer hides coarse PWM, which makes the two unknowns likely to be linked. The measurement on hardware day: at FA, step DAPC one level at a time from the physical minimum upward with a lux meter fixed against the tape, and count the distinct readings. Repeat at F1 or F2. If FA is coarse and F2 is fine, the PWM setting becomes a choice between camera-safe output and smooth low-level fades.

## Unknowns

Command names are python-dali's. DT8 queries need `EnableDeviceType(8)` first.

| Unknown                                          | Why the simulator or the app cares                                                                            | What settles it                                                                                                                                                                              |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Colour types in C2                               | Whether Tc commands work on driver A at all                                                                   | `QueryColourTypeFeatures` on address 0: the "Tc capable" bit and the RGBWAF channel count. Then `QueryColourStatus` after a Tc activate.                                                     |
| Colour types in C5                               | How to drive the two whites on driver B                                                                       | `QueryColourTypeFeatures` on address 1: RGBWAF channel count (5 expected if the whites are W and A), and the "Tc capable" and "xy capable" bits.                                             |
| Channel to colour mapping in C5                  | Which RGBWAF channel is warm and which is cool                                                                | `QueryAssignedColour` with DTR0 = 0 to 5, then light one channel at a time and look.                                                                                                         |
| Device types reported                            | Whether it answers as DT6, DT8 or both                                                                        | `QueryDeviceType`, and `QueryNextDeviceType` if the answer is 255.                                                                                                                           |
| Physical minimum                                 | The dimmest possible level, and where fades from off start                                                    | `QueryPhysicalMinimum`, then `QueryMinLevel`.                                                                                                                                                |
| Tc limits in C2                                  | The range of the colour temperature slider, and clamping                                                      | `QueryColourValue` with DTR0 = 128, 129, 130 and 131 (coolest, physical coolest, warmest, physical warmest).                                                                                 |
| Whether Tc limits can be stored                  | Matching the driver to the 2700 to 6500 K tape                                                                | `StoreColourTemperatureTcLimit`, then read back.                                                                                                                                             |
| Tc mixing law                                    | Whether brightness holds steady as colour temperature changes                                                 | Lux meter at a fixed arc level while stepping Tc from warmest to coolest. Constant lux means the two channels sum to a constant. A hump in the middle means both channels run high together. |
| RGBWAF scaling under arc level                   | Whether a channel level of 127 means half the duty or half the log range, and how the arc level multiplies it | Lux meter on one channel: sweep the channel level at arc level 254, then sweep the arc level with the channel at 254.                                                                        |
| RGBWAF control default                           | Channel control or colour control, and which channels are linked                                              | `QueryRBGWAFControl`.                                                                                                                                                                        |
| Automatic activation                             | Whether a DAPC applies a pending temporary colour                                                             | `QueryGearFeaturesStatus`, bit 0.                                                                                                                                                            |
| Colour fade                                      | Whether a colour change follows the fade time                                                                 | Set a 4 s fade, activate a new colour and watch. `QueryStatus` bit 4 (fade running) during it.                                                                                               |
| Fade from off                                    | Whether a fade from 0 starts at the minimum level at once, and any soft start                                 | Set a long fade, send a DAPC from off and time it.                                                                                                                                           |
| Extended fade time                               | Fades up to 16 minutes in one command                                                                         | `QueryExtendedFadeTime` after `SetExtendedFadeTime`. Part 102 v2.0 certification implies it is there.                                                                                        |
| Power-on and system-failure defaults             | The gear safety profile (S1)                                                                                  | `QueryPowerOnLevel`, `QuerySystemFailureLevel`, and the DT8 power-on colour through `QueryColourValue`. Expect 254 for both levels.                                                          |
| Linear dimming curve                             | Whether part 207's curve selection is honoured                                                                | `QueryDimmingCurve`, then `SelectDimmingCurve` with DTR0 = 1 and read back. The app should leave it logarithmic.                                                                             |
| Fast fade time                                   | Fades shorter than 0.7 s                                                                                      | `QueryMinFastFadeTime` and `QueryFastFadeTime` (device type 6).                                                                                                                              |
| PWM steps at FA                                  | Smoothness of slow dim fades                                                                                  | The lux meter step count described above.                                                                                                                                                    |
| Firmware and hardware version on the bench units | Whether they match the certified 2.0                                                                          | Memory bank 0, read with `ReadMemoryLocation`. Also `QueryVersionNumber` and `QueryExtendedVersionNumber` for device types 6 and 8.                                                          |
| Default light type and PWM frequency             | What a unit does after a factory reset                                                                        | Not settable by DALI as far as the manuals show. Note the display after any reset.                                                                                                           |
| Behaviour of RESET                               | Whether it changes light type, PWM or address (it should not)                                                 | Send it once on the bench with the tapes covered or the supply current limited, then re-read everything. RESET is blocked by default in the app.                                             |
| Time from power-up to light                      | Whether the driver flashes at full output before a power-on level of 0 applies                                | Power-cycle with POWER ON LEVEL set to 0 and watch. The DiiA listing does not tick "time to first light under 500 ms".                                                                       |

## Measured on hardware day (2026-12-22)

Two DA5-L drivers, read over the hasseb with queries only (`tools/read_as_shipped.py`) before the app wrote anything, then tried from the console with the tapes on. Driver A is at address 0 in C2 with tape A. Driver B is at address 1 in C5 with tape B. ADR 0025 has the decisions that follow.

### As shipped, both drivers

| What                       | Read                                                                |
| -------------------------- | ------------------------------------------------------------------- |
| Device types               | 6 and 8                                                             |
| Part 102 version           | 2.0. Memory bank 0 gives firmware 2.1 and hardware 1.0              |
| Status                     | 164: lamp on, reset state, power cycle seen                         |
| Actual level               | 254                                                                 |
| Physical minimum, MIN, MAX | 1, 1, 254                                                           |
| POWER ON, SYSTEM FAILURE   | 254, 254                                                            |
| Fade time, fade rate       | 0, 7. Extended fade time 0                                          |
| Fast fade time             | 0, with a minimum of 1                                              |
| Groups and scenes          | None. Every scene reads MASK                                        |
| Dimming curve              | Standard (0)                                                        |
| Gear features              | 1: automatic activation on                                          |
| Tc limits                  | 160 to 400 mirek (6250 to 2500 K). The physical limits are the same |
| Assigned colours           | None                                                                |

### Colour types

| Driver | Colour type features | Meaning                       | Colour as shipped                                         |
| ------ | -------------------- | ----------------------------- | --------------------------------------------------------- |
| A, C2  | 2                    | Tc only                       | 400 mirek                                                 |
| B, C5  | 98                   | Tc, and three RGBWAF channels | 304 mirek. RGBWAF values all read 255, RGBWAF control 192 |

This settles the three accounts above. C2 is Tc. C5 is Tc beside three channels, not five channels.

### Behaviour seen

- **C5 lights one colour type at a time.** A colour temperature lights the two whites. SET TEMPORARY RGB DIMLEVEL with ACTIVATE lights red, green and blue, on channels 0, 1 and 2 in that order, and puts the whites out. Colour status then reads 128. SET TEMPORARY WAF DIMLEVEL changes nothing. A colour temperature puts the colours out and brings the whites back.
- **Tape A follows `tc`** at 2700 K, 6000 K and 4000 K at 10%, and OFF is at once.
- **POWER ON LEVEL 0 is accepted** and kept through a power cycle of 10 s. The tape stays dark at power-up, with no flash.
- **The power-on colour is kept.** With the profile's 370 mirek stored and the tape last at 167 mirek, a power cycle, ACTIVATE and a level brought it up at 370 mirek. The light came on with the level, not the ACTIVATE.
- **A lost bus changes the colour, not the level.** With SYSTEM FAILURE LEVEL 255 the level held, and tape A went from 167 to 400 mirek when the bus supply was pulled, and stayed there. The driver keeps a failure colour of its own. With 65535 stored as that colour (SET TEMPORARY COLOUR TEMPERATURE 65535, then SET SYSTEM FAILURE LEVEL), the bus pull left it at 167 mirek.
- **Lowering MAX LEVEL below the level pulls the output down at once,** as a step: level 200, MAX LEVEL 150, read 150 at once and after 2 s.
- **Send-twice configuration commands store.**
- **Unplugging the hasseb's USB** leaves the tape at its level. The bus supply stays up, so this is not a bus failure.

### Still unknown

The fades (colour fade, fade from off, the real duration of each setting), the Tc mixing law and channel scaling (lux meter), which of tape A's whites is which terminal, the limits when a Tc outside them is asked for, whether a store clears the temporary colour, a lost bus while RGB is active on driver B, what a driver does when the bus returns, RESET, and the display in each light type. The 5C light type, with an address for each of the five outputs, has not been tried.

## Measured at the second bench session (2026-12-23)

The walk-through was `docs/BENCH_SESSION_2.md`. Driver A is C2 at address 0, driver B is C5 at address 1, both at FA (16 kHz) unless said. The fade figures come from `tools/fade_bench.py` (12 steps, 1,150 frames, none lost).

| Subject                                  | What the drivers did                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A lost bus, whites lit                   | Tape A, and tape B on its whites, held their colour and level through a two second loss of bus power. The stored failure colour is a colour temperature of MASK ("no change")                                                                                                                                                                                 |
| A lost bus, colours lit                  | Tape B on red changed to white as the bus dropped, at the same level, and then reported colour temperature active (colour status 32). The white looked about the same as the last white it had shown                                                                                                                                                          |
| A masked colour load                     | A colour temperature of MASK followed by ACTIVATE switched tape B from red to its whites (status 128 to 32). RGB levels of MASK followed by ACTIVATE switched it from white back to red (32 to 128). The side it switches to comes back as it last was. A WAF load alone (W at 254, sent while red was lit) changed nothing. From the whites it was not tried |
| The ends of the colour temperature range | On tape A 2500 K lit one set of LEDs and 6250 K the other, with only one set lit at each end                                                                                                                                                                                                                                                                  |
| Below 1%                                 | The drivers dim below the manual's 1%: level 43 is visibly dimmer than 85 on every tape. Levels 5 and 10 look the same                                                                                                                                                                                                                                        |
| The bottom at FA                         | A 4000 K white is dark at level 1 and lit at level 5. One channel alone (2500 K on tape A, red on tape B) is lit at level 1                                                                                                                                                                                                                                   |
| The bottom at F2                         | On tape A at 2 kHz a 4000 K white is lit at level 1, and dimmer there than at level 43                                                                                                                                                                                                                                                                        |
| Changing the PWM frequency               | Kept the stored settings: MAX LEVEL read 219 before and after, at F2 and back at FA                                                                                                                                                                                                                                                                           |
| The buttons                              | Both held for two seconds: the light type, changed with up or down. Both pressed again: the PWM frequency. A single press at rest: the address. A change is stored when the display returns to the address                                                                                                                                                    |
| A scene and colour                       | SET SCENE stores the colour handed over as the temporary colour directly before it, not the colour that is lit. With no temporary colour, the scene holds a level and no colour. Tried on tape A with colour temperature. In one run of five the hand-over did not take, cause not found                                                                      |
| Storing colour temperature limits        | Accepted: the coolest limit was stored as 161, read back as 161, and put back to 160                                                                                                                                                                                                                                                                          |
| STORE GEAR FEATURES/STATUS               | Accepted: automatic activation was stored as 0, read back as 0, and put back to 1                                                                                                                                                                                                                                                                             |
| Level fades                              | A 4 s fade takes 4 s, with the fade bit set throughout and 14 or 15 levels reported on the way. Smooth to the eye going up. From off it starts with a visible first step. Down to off it is steppy and a little jittery at the end, and the lamp reports off at about 4.3 s                                                                                   |
| A new level during a fade                | The fade turns round and takes a fresh fade time from that point                                                                                                                                                                                                                                                                                              |
| OFF during a fade                        | Dark at once                                                                                                                                                                                                                                                                                                                                                  |
| Colour temperature fades                 | No fade set: instant. With a fade time of 4 s or 16 s: a cross-fade of that length, fade bit set, in-between values reported                                                                                                                                                                                                                                  |
| An RGB fade                              | Red to blue over 16 s is a fade by the reported channel levels. To the eye it is abrupt from red to purple and smooth after                                                                                                                                                                                                                                   |
| A change of colour type with a fade set  | A jump both ways between tape B's whites and colours. No fade bit. White and colour were never lit together                                                                                                                                                                                                                                                   |
| The fade settings                        | Fade time, fade rate and extended fade time each read back correctly 20 times in 20                                                                                                                                                                                                                                                                           |
| Both mode                                | No divergence over eight commands on both tapes (colour temperature, level, RGB, off)                                                                                                                                                                                                                                                                         |
| Panic and Escape twice                   | Each put the tape out at once                                                                                                                                                                                                                                                                                                                                 |
| 5C                                       | Offered by these units. Driver B answered at five addresses in a row from the one set on the buttons (1 to 5), each as device type 6 only, with no colour features                                                                                                                                                                                            |
| QUERY COLOUR STATUS with a colour loaded | With red loaded as the temporary colour and tape B still lit white, the status already read 128 (RGBWAF active), and the channel values still read the old colour. The other way round it read 32 with red still lit. So the status names the side of a loaded temporary colour before ACTIVATE. Seen in the two changes of side in `tools/fade_bench.py`     |
| Changing the light type                  | Resets the driver each way: no short address (the display shows FF), level 254, MAX LEVEL 254, POWER ON LEVEL and SYSTEM FAILURE LEVEL 254. Back in C5 with address 01 set, it reported device types 6 and 8 again, and was lit on its colours at level 254                                                                                                   |

Not tried: scenes and stored limits on tape B, mixing a colour in 5C, and the rest of test plan part 8.

### Memory bank 0

Read by `tools/read_as_shipped.py` in C2, C5 and 5C. Every address gave the values below, which differ only at 0x1A. Locations 0x0B to 0x12 hold the identification number of the unit, which is not recorded here.

| Location     | Read              | Meaning                                                                                          |
| ------------ | ----------------- | ------------------------------------------------------------------------------------------------ |
| 0x01         | No answer         | Not used                                                                                         |
| 0x02         | 1                 | The last memory bank there is. Bank 1 has not been read                                          |
| 0x03 to 0x08 | 06 58 23 32 A8 FC | The GTIN, 6975617411324, as in the DALI Alliance listing                                         |
| 0x09, 0x0A   | 2, 1              | Firmware 2.1. The listing has 2.0                                                                |
| 0x15, 0x16   | 8, 8              | The parts 101 and 102 it follows, both 2.0                                                       |
| 0x17         | 255               | No part 103: it is not a control device                                                          |
| 0x18, 0x19   | 0, 1              | No control devices, and one control gear in the unit. It says one in 5C too, where five answer   |
| 0x1A         | 0 to 4            | The place of this gear in its unit. 0 in C2 and C5. In 5C the five addresses give 0 to 4 in turn |

The place at 0x1A is how the app tells five outputs of one driver from five drivers (ADR 0029). It gives the order of the outputs, not their colours.

### Whether DALI can set or read the light type or the PWM frequency

Looked for again on 2026-12-24, for Stage 12b. No way was found to set either one, or to read the frequency.

- Neither manual (M102, M100) gives a DALI command for them. Both give the buttons only.
- No published memory bank has a place for either, and nothing in bank 0 changes with the light type but the place at 0x1A.
- The operating mode reads 0, the standard mode, in C2, C5 and 5C, so the driver does not show its light type there.

The light type can be told from the replies: device types 6 and 8 at one address in C5, and device type 6 alone at five addresses in 5C, with places 0 to 4. The app keeps the frequency as a note set by hand.

## Simulator profile defaults until hardware day

Each is a setting on the profile, not a constant in the code.

| Setting                                         | Default                                                                                                          | Basis                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Physical minimum                                | 1 (measured)                                                                                                     | Both drivers report 1, and level 43 is visibly dimmer than level 85 (second bench session). The manual's "1 -100%" is not a hard floor.                                                                                                                             |
| Dimming curve                                   | Logarithmic                                                                                                      | Both manuals.                                                                                                                                                                                                                                                       |
| C2 presentation                                 | Tc, with an RGBWAF (two linked channels) alternative                                                             | The manual's "DT8-TC" against the DiiA listing.                                                                                                                                                                                                                     |
| Outputs in 5C                                   | Red, green, blue, warm white, cool white, from the first address up                                              | The terminal order on the label. The DA4-L manual gives its channels consecutive addresses. Not checked on the DA5-L.                                                                                                                                               |
| C5 presentation                                 | Tc beside three RGBWAF channels, one side lit at a time (measured). Five RGBWAF channels stays as an alternative | Hardware day: COLOUR TYPE FEATURES 98, and what the tape did.                                                                                                                                                                                                       |
| Tc limits                                       | 2500 to 6250 K (400 to 160 mirek) (measured)                                                                     | Hardware day: both drivers report these limits.                                                                                                                                                                                                                     |
| Tc mixing                                       | Linear cross-fade at constant total duty, flagged as a placeholder                                               | No source. It is the simplest law, and the alternative is a profile option.                                                                                                                                                                                         |
| Power-on level, system failure level, max level | 254, 254, 254                                                                                                    | DALI defaults (see `dali.md`), and the DP4 and DA-12A-2 manuals show the same on other Skydance gear.                                                                                                                                                               |
| PWM steps at FA                                 | Unlimited (no quantisation), with an option to quantise                                                          | About 750 steps fits what was seen at FA (a 4000 K white dark at level 1 and lit at level 5, one channel alone lit at level 1), and about 6,000 fits F2. It is a fit, not a count, and quantising changes what the rate guard measures, so it stays off by default. |

## Hardware-day list

1. Before anything else, read both drivers: device types, colour type features, assigned colours, physical minimum, min and max level, power-on and system-failure levels, Tc limits, fade time and rate, extended fade time, gear features, version numbers and memory bank 0.
2. Record what the display shows in each light type, and the default PWM setting if a unit is ever reset.
3. Run the first-light steps. If step 5 or 6 does nothing on driver A, C2 is not Tc: switch the app's C2 profile and re-run.
4. Lux meter sweeps: level steps at the bottom of the range at FA and at F2, the Tc sweep at a fixed level, and the single-channel RGBWAF sweeps.
5. Time a fade from off, a colour fade and an extended fade.
6. Power-cycle with the safety profile written, and watch for any flash before the power-on level applies.
7. Work through part 8 of the checklist in `docs/TEST_PLAN.md` section 10: the read-backs, timings and faults the rate guard's hardware rules wait on (ADR 0019). They include the colour and the temporary colour as read back, the fade-running bit during a colour fade, whether a fade setting is always taken, how long each fade time runs, and what a colour change does at fade time 0.
