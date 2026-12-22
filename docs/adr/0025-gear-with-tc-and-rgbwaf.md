# ADR 0025: gear that reports colour temperature and RGBWAF channels both

Status: accepted

Date: 2026-12-22

## Context

SPEC D2 said the app drives an address one way: colour temperature if the gear is Tc capable, RGBWAF channels otherwise. The research gave three accounts of how the DA5-L presents its C5 light type (RGB with two whites), and the simulator took the one with five RGBWAF channels as its default.

Hardware day (Stage 12, 2026-12-22) settled it for the driver on the bench, firmware 2.1:

- In C5 the driver reports COLOUR TYPE FEATURES 98: Tc capable, and three RGBWAF channels.
- A colour temperature lights the two whites and puts the colours out.
- SET TEMPORARY RGB DIMLEVEL with ACTIVATE lights red, green and blue, each on its own channel in that order, and puts the whites out. Colour status then reads 128 (RGBWAF active).
- SET TEMPORARY WAF DIMLEVEL changes nothing.
- A colour temperature after that puts the colours out and brings the whites back.

So the driver has two colour types and lights by the one last activated. Whites and colours cannot be lit together in C5.

Under D2 the app refused `rgb 1 ...` with "A1 does not report RGBWAF channels", because the driver also reports Tc. The colours could be reached only by typing the DALI commands by name.

Two more findings bear on colour gear:

- With SYSTEM FAILURE LEVEL 255 a lost bus left the level alone and changed the colour: tape A went from 167 to 400 mirek. The driver keeps a failure colour beside the failure level and applies it even at 255. With 65535 (MASK) stored as that colour, the tape kept its colour.
- On Hardware and Both the ceiling's mix rule counted this driver as its whites and three channels lit together, four parts, and held tape B to a quarter of the ceiling.

## Decision

### An address takes any colour control its gear reports

`takes(facts, control)` in `src/engine/inventory.ts` answers whether an address takes colour temperature or RGBWAF. Gear that reports both takes either. The engine's colour check and the console's `tc` and `rgb` use it, so `rgb 1 254 0 0` now goes to tape B.

`drive`, the one control the app picks when it has to pick, is unchanged: colour temperature when the gear is Tc capable. The Playground, looks, sequences and effects still use it, so they drive tape B by colour temperature only. See "Left for later".

### The simulator lights one side at a time

A colour in the simulator carries the colour type in force. The DA5-L model's C5 presented as Tc beside RGB drives its whites only under Tc and its three channels only under RGBWAF. The type changes when the change starts, as the tape did at ACTIVATE.

### The mix rule counts such gear as its brighter side

For gear that reports Tc and channels both, the ceiling's measure is the larger of 1 (the whites) and the sum of the channels, not their total. The governor does not track which colour type is in force, so it takes the worse of the two. On Hardware, where channel values are not known and count as full, tape B is held to a third of the ceiling.

The worst case for gear that has reported nothing is unchanged: Tc and six channels, all lit together.

A lowered level's note now gives the level that goes out.

### The safety profile stores "no change" as the failure colour

On gear that reports Tc, the profile sends SET TEMPORARY COLOUR TEMPERATURE 65535 before SET SYSTEM FAILURE LEVEL 255. A lost bus then changes neither level nor colour. The simulator applies a stored failure colour at failure level 255, as the driver does.

The load and the store go in one transaction, so nothing can use the temporary colour up between them.

Gear with RGBWAF channels and no Tc gets no such load. None is on the bench, and the mix rule counts a masked channel as full. If such a driver keeps its temporary colour through a store, the profile's warm power-on mix is stored as its failure colour too, and a lost bus would turn it to that mix. Whether a store clears the temporary colour is not known.

The simulator has a setting for what a stored 65535 does while the RGBWAF channels are lit (`maskedTcStored`): by default the colours stay lit, as ACTIVATE treats 65535. It has not been tried on driver B.

## Consequences

- The console drives tape B's whites and its colours on the bench.
- Tape B's level on Hardware is held to about 13% at the default ceiling, up from about 10%. Its whites could go to the full ceiling if the governor knew the colour type in force. That needs the type tracked through every way it can change without the app (a scene, a power cycle, a lost bus, another controller), so it is not done here.
- The ceiling stays a comfort feature. MAX LEVEL in the driver bounds each side on its own.

## Left for later

- The simulated bench still presents tape B with five RGBWAF channels, and the simulator's Tc limits are still the placeholder 154 to 370 mirek (the drivers report 160 to 400). Changing the defaults moves the Playground, the design pages, about 30 tests and the manual's pictures.
- The Playground and the design pages take one control for each address. Offering both on tape B is UI work.
- Both wait on a question for the client: whether white and colour should mix on tape B. The DA5-L's 5C light type gives each of the five outputs its own address, which would allow it and would change how tape B is driven again.
- Untried: a lost bus while RGB is active on driver B, and whether a store clears the temporary colour.
