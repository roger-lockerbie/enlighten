# Status

## Where the build is up to

Stages 0 to 11 are merged. The repo is public under Apache-2.0, and v0.1.0 was released on 2026-11-26 from `8d66815`, with the owner's yes to the licence, the public switch and the tag. Between stages, the console gained help for every DALI command and `explain` (ADR 0023), merged as PR 25 on 2026-11-26. Version 0.2.0 carries it, tagged at the owner's request. Stage 11b (user documentation, ADR 0024) is PR 27, and version 0.3.0 carries it, tagged at the owner's request on 2026-11-27.

Stage 12 (hardware day) is merged as PR 47 (2026-12-24), after two bench sessions on 2026-12-22 and 2026-12-23. Stage 12b is built on the branch `stage-12b-light-type`: tape B as C5 or 5C, chosen in the app. It is done when the owner has run `docs/BENCH_SESSION_3.md` and the answers to its two questions are recorded. See "Stage 12b" below and "Next" at the end.

## Done in Stage 0

- Repo initialised on `main`. Review subagents moved to `.claude/agents/`.
- Toolchain pinned: Node 26.13.1, pnpm 12.18.0, TypeScript 6.0.3, Vite 8, Svelte 5, Vitest 5, Playwright 1.65 (Chromium only), ESLint 10.
- pnpm hardened (see `docs/DEPENDENCIES.md`).
- Security headers served by `vite preview` on 127.0.0.1:47821, with a meta-tag fallback in the build. The dev server uses 127.0.0.1:47820 and relaxes only what hot reload needs.
- Placeholder page, e2e CSP test, lint sink test, header unit and property tests.
- CI, CodeQL and Dependabot workflows written, with every action pinned to a commit SHA.
- `tools/golden/` requirements locked and installed into a git-ignored venv.

- `security-reviewer` run on the diff. Medium findings fixed, the rest logged in `docs/SECURITY_FINDINGS.md`.

## Open items

- The repo is public, with Dependabot alerts, CodeQL and the `main` and `v*` rulesets on (Stage 11).
- Commits use the GitHub noreply email.

## Stage 1 (research), merged

The ten documents are in `docs/research/`. `SUMMARY.md` lists the findings that change the brief and the owner's decisions on them. Each document lists what it could not confirm. Nothing has been measured on hardware.

## Stage 2 (design), merged

Branch `stage-2-design`. From this stage on, these documents are the authority, and the brief and `CLAUDE.md` are background:

- `docs/SPEC.md`: features and acceptance criteria for R1 to R16 and S1 to S6, the governor's rule table, the console language, the script format, the workspace file, the server protocol, and the traceability table.
- `docs/ARCHITECTURE.md`: modules, interfaces, the one path through the governor, the three output targets, the server, persistence and the folder layout.
- `docs/THREAT_MODEL.md`, `docs/TEST_PLAN.md` (with the hardware-day checklist), `docs/UI.md` with wireframes in `docs/wireframes/`.
- ADRs 0002 to 0010 in `docs/adr/`.
- `docs/OPEN_QUESTIONS.md`: nothing is open for the owner or the client. It lists what waits on hardware.

The spike is on `spike/stage-2-stack`, pushed and not merged. Its results are in ADR 0002: the default stack passed every check under the strict CSP and Trusted Types.

Decisions the owner made during this stage: panic's safe level is off, the server uses the `websockets` library, the server stays a relay with no rate limit of its own, and the answers to the Stage 2 questions, recorded as decisions 10 to 19 in `docs/research/SUMMARY.md`.

`docs/STAGES.md` now matches the design for Stages 3, 4, 5 and 12.

## Stage 3 (DALI core, simulator and safety governor), merged

Branch `stage-3-core`. What is in it:

- `tools/golden/generate.py` and the fixtures in `tests/golden/` (`pnpm golden`). `src/dali` is byte-equal to python-dali for every supported command and a decode sweep, with one documented departure (ADR 0011).
- `src/sim`: the DA5-L profile with every unknown as a sourced setting and a hardware-day check, the gear model, the simulated bus. Behaviour tests per section of `dali.md`, and the differential check against python-dali's fake gear.
- `src/bus`: the clock, timing with floors, and the scheduler with panic.
- `src/safety`: the governor (rule table, mix rule, rate guard, safety profile, ceiling, panic), and on hardware a shadow built from scan read-backs. ADR 0011 records the interfaces as built and the rate guard's exact rules.
- Property tests on a virtual-clock bench, including a hardware variant where the real gear differs from anything the governor starts with. All 15 pass at 1,000 runs each.
- `pnpm verify` runs `pnpm coverage`: 99% of lines on the pure core and over 95% of branches on `src/safety`.
- `pnpm mutate` scores 94.73% (94.46% on `src/safety`), past the 85% target. Every surviving mutant in `src/safety` is listed with its reason in `docs/MUTATION.md`. The runs found gaps in the tests, now closed, and one bug: a governor accepted a starting ceiling outside arc levels 1 to 254. That is fixed.
- Reviews: `dali-reviewer` passed with follow-ups, all fixed and re-checked. `security-reviewer` failed the first run (hardware shadow) and the first re-run (rescan staleness). Both were fixed, and the second re-run passed with follow-ups, which are fixed or logged in `docs/SECURITY_FINDINGS.md`.

Owner decision on the ceiling. When the ceiling is lowered while a driver is fading down from above the new ceiling, and that driver does not pull its output down to a lower MAX LEVEL, `lowerCeiling` sends the hold DAPC and then an OFF, because the light is still above the new ceiling while it fades. The owner chose to keep the OFF as the safe choice. With the profile default (`maxLowerPullsDown: true`, a hardware-day item) the case does not arise. `src/safety/ceiling.edges.test.ts` pins it.

Carried to Stage 4: the router with single-use, time-bound approvals; `RealClock`; the hasseb report builder and its G-hasseb test; the transport keeping frames in order when panic stops waiting after 100 ms.

## Stage 4 (transports and the hasseb), merged

Branch `stage-4-transports`. ADR 0012 records what was built and the choices made. What is in it:

- `src/bus/clock.ts`: `TimerClock`, the real clock, with timers as wake-ups only.
- `src/transport/`: `SimTransport`, the server protocol codec and `ServerTransport`, pure through an injected socket.
- `src/engine/`: the router (approvals used once per frame, in order and in time), the engine (targets, fresh hardware state on every connect, drops, panic, the heartbeat watchdog, ceiling, unlocks, requests), discovery, the divergence gate and background check for Both, the coalescer, commissioning, the hardware check, and the page and worker protocol.
- `src/workers/`: the bus worker shell and the one Trusted Types policy. `src/ui/`: the page's bus client and an interim page (top bar, banners, Devices page). Stage 5 builds the shell.
- `server/`: the hardware server, its fake hasseb and bench (`pnpm server:demo`), and its pytest suite (`pnpm test:server`). websockets 17.4, so Python 3.11 or later.
- e2e: E-modes and E-server against the server with its fake (`playwright.server.config.ts`), run by `pnpm e2e` after the preview tests. CI installs the server from hashes and runs its tests.
- SPEC section 9 fixes the encoding and adds `STOPPED`. ADR 0002 items 2 to 4 and `hid=()`, `fullscreen=()` moved here from Stage 5, because Stage 4 adds the first worker.

Stage close:

- `pnpm verify` passes: lint, typecheck, 2,322 unit and property tests at 98.46% line coverage on the pure core, the build, and both e2e configs (3 and 13 tests). The server's pytest suite runs in CI.
- `PROP_RUNS=1000 pnpm test:prop` passes. Two runs found counterexamples on unseen hardware, both present since Stage 3: a real gap in the rate guard (S4-P1, fixed with `uniteTimes`) and a fault in the test's own checker (S4-P4, fixed). Both are now fixed examples in the property.
- `pnpm mutate` scores 96.69% (96.58% on `src/safety`). Every survivor is explained in `docs/MUTATION.md`.
- `security-reviewer` and `dali-reviewer` ran on the diff, and again on each fix (the checker fix had the DALI review). Findings are fixed or logged in `docs/SECURITY_FINDINGS.md` (S4-H1 to S4-P5).

Open, for the owner or later stages:

- **S5-P1 (High, open):** a gap in the rate guard on unseen DT8 hardware, from Stage 3 or 4. It needs a change to `src/safety` with property tests. On 2026-11-16 the owner chose to leave it for a later stage.

- S4-D6: lowering the ceiling on hardware with a DT8 colour unknown landed late. Fixed in Stage 5 by the owner's choice (ADR 0013).
- S4-R9: the hardware shadow assumes automatic activation is on and does not apply the gear features it reads. Needs a `src/safety` change once the DA5-L's setting is known.
- S4-P2 and S4-P3 are accepted, with property generators as follow-ups.
- WebHID is not built. The Stage 4 page is interim, and Stage 5 builds the shell.

## Stage 5 (app shell, design system and playground), merged

Branch `stage-5-shell`. ADR 0013 records what was built and the owner's four planning decisions. What is in it:

- The shell from `docs/UI.md`:
  - The top bar: target and connection, the ceiling with its verified count, bus use, unlocks, and Panic.
  - The rail for the four built pages, reached with Alt-1 to Alt-4.
  - A collapsible inspector.
  - A placeholder console drawer: Ctrl-` opens it and it remembers its height.
  - F6 between regions, and the banner line.
- The design system:
  - The dark tokens.
  - Inter and JetBrains Mono, self-hosted with their licences and checked sums.
  - Accessible components: paired sliders, number fields, segmented controls, the colour and fade pickers, toggles, dialogs opened with `show()`, typed confirmations, and status chips.
- The pages:
  - Playground: one panel for each driver as it reports itself, Live and Commit, and feedback on what was sent, clamped, held or refused. The 2D bench preview sits below, labelled "estimated", or "prediction" on hardware.
  - Devices: names, and the simulator's settings with each one's source and hardware-day check.
  - Bus monitor: 2,000 frames, filters, and the divergence log.
  - Settings: preferences, workspace export and import, records set aside, and the key legend.
- The ceiling dialog: lowering takes effect at once, and raising needs the new value typed. A stored ceiling above the default is offered back, not applied, at start.
- `src/store`: the hand-written validator, preferences, migrations and workspace version 1. IndexedDB goes through `src/ui/idb.ts`.
- The engine gives the page live light, feedback, numbered monitor lines and the bench set-up. New intents: colour temperature, RGBWAF, and Apply. A moving level uses the DAPC sequence.
- S4-D6 is fixed, the owner's choice: lit gear is turned down, with its MAX LEVEL write where the governor takes it, before the profile work.
- The Permissions-Policy turns off 31 features. A style attribute in a component is a lint error. `src/light` and `src/store` joined the pure core.
- The fake server has a `max-level` quirk, for the mismatch test.

Stage close:

- `pnpm verify` passes:
  - lint and the typecheck
  - 2,463 unit and property tests, at 98.32% line coverage and 92.16% branch coverage on the pure core
  - the build
  - 26 preview e2e tests and 16 against the server's fake
- `PROP_RUNS=1000 pnpm test:prop` passed on the S4-D6 fix. A second 1,000-run pass at the end of the stage found S5-P1: P-rate on unseen hardware, two swings in a second on a C5 driver through automatic activation. It fails on `main` too, so it predates this stage. It is open, for the owner, with the counterexample saved. A third 1,000-run pass after the S5-D19 fix passed: the failure needs a seed that run did not draw.
- V-ui baselines for macOS are in `e2e/visual/` (`pnpm e2e:visual`, by hand, not in CI).
- `pnpm mutate` scores 93.92% (93.61% on `src/safety`), past the 85% target, on a fresh run at `76138cb`. The run found S5-D19: the S5-D13 fix had no effect. That is fixed, and targeted runs after the fix give `src/safety/ceiling.ts` 97.79%. Every survivor in `src/safety` is listed in `docs/MUTATION.md`. 57 of them are in unchanged code that Stage 4's run killed only through its checker's false failures (S4-P4). A spot check confirms this for one, and the rest are listed, not yet analysed one by one.
- `security-reviewer` passed the stage with follow-ups. `dali-reviewer` passed the S5-D19 fix and its re-check with follow-ups, all taken. Before that, `dali-reviewer` failed the stage on S5-D1: changing a simulator setting could flash the bench past the rate guard. Every finding is fixed or accepted with a reason in `docs/SECURITY_FINDINGS.md` (S5-M1 to S5-D19, and S5-P1 for the owner). Two fixes changed the design in ADR 0013:
  - the bench waits 2 s after a rebuild
  - Apply activates the colour before the level unless the driver reports automatic activation

Open, for the owner or later stages:

- **S5-P1 (High, open):** a gap in the rate guard on unseen DT8 hardware, from Stage 3 or 4. It needs a change to `src/safety` with property tests. On 2026-11-16 the owner chose to leave it for a later stage.

- Tests aimed at the 57 mutants that only the old checker killed (`docs/MUTATION.md`, last group), starting with the sampling in `src/safety/rate/trace.ts`.
- Groups as a target for the playground's controls are not built.
- The manual checks in Chrome, Brave, Firefox and Safari are for the owner at review: this session drove only the built-in Chromium.
- three.js waits for Stage 7. `e2e/bundle.spec.ts` checks that the entry chunk stays free of lazy chunks and under 250 kB.
- S4-R9 (the hardware shadow assumes automatic activation is on) is unchanged. Apply no longer relies on it.

## Stage 6 (console and scripts), merged

Branch `stage-6-console`. ADR 0014 records what was built and the owner's five planning decisions. What is in it:

- `src/console/`, pure: the binding table, the line editor (kill ring, undo and redo, search, word moves as zsh does them), history with expansion and the zsh error texts, the lexer and values, DALI names from the command table, the line parser, completion, reply texts and help.
- `src/script/`, pure: the script parser with ADR 0007's limits, the printer, and the built-in `first-light`, which follows `tools/first_light.py` and never passes the ceiling.
- `src/engine/console.ts`: `ConsoleExec`, which runs every friendly and DALI command through `Engine.request` and the governor. The engine runs lines and scripts as jobs that panic, a target change, the watchdog and Ctrl-C stop. The worker parses every line and script again. New protocol calls: `console`, `runScript`, `scriptContinue` and `stopConsole`.
- `src/store`: preferences version 2 (history length, the leading-space rule, verify mode), the history and scripts records, and workspace version 2 with its migration.
- The UI: the console drawer, the Scripts page (Alt-5), a screen wake lock while a script runs, an unload guard, and the history settings and key legend in Settings.
- e2e: E-console, E-keys and E-script, a script that tries to raise the ceiling, and panic mid-script.
- SPEC sections 6, 7 and 8, `docs/UI.md` and `docs/TEST_PLAN.md` follow what was built.

After the first reviews, `pnpm verify` found S6-P1, a rate guard gap from earlier stages. The owner chose to fix it in this stage (ADR 0015), and then to fix the re-review's S6-R4 and the property findings S6-P5 and S6-P6 as well (ADR 0016). These changed `src/safety`:

- Hard steps are dated where they happen. A RESET and its OFF are one hard step, and a change made while the OFF is pending is judged with it (ADR 0015).
- Change from fades that ran 0.7 s or longer is slow and never a hard step, read from the drivers' fade plans. Fast change above 2 within 0.7 s is a hard step from where it starts (ADR 0016).
- On hardware, gear in an unknown state changes only on its own while nothing else moves (ADR 0016).
- A console RESET runs the engine's full reset sequence (S6-R1).

Stage close:

- `pnpm verify` passes:
  - lint and the typecheck
  - 2,685 unit and property tests, at 98.63% line coverage and 92.49% branch coverage on the pure core
  - the build
  - 39 preview e2e tests and 16 against the server's fake
- The last 1,000-run property pass on the final code: 44 of 47 tests pass. Three find a hard-step breach the guard missed, each logged for the rate guard stage (S6-P14 to S6-P16). None involves the swing limit, and no other property failed.
- `security-reviewer` and `dali-reviewer` passed the console and scripts with follow-ups, all fixed or logged. The rate guard fixes went through four more rounds of both reviews and three 1,000-run passes (S6-R, S6-P, S6-S, S6-S16, S6-D16, S6-S17, S6-D17, S6-S18 and S6-D18 in `docs/SECURITY_FINDINGS.md`). Each round found new cases where the guard and the trace checker date one hard step differently by where the samples fall. The last `dali-reviewer` pass failed the guard on S6-D18-1 to S6-D18-5, and one of those, S6-D18-2, came from the S6-P13 fix, which is reverted. On 2026-11-18 the owner chose to stop patching and give the rate guard a stage of its own.
- `pnpm mutate` was not rerun in this stage.

Open, for the owner or later stages:

- **A rate guard stage, before Stage 7 or beside it:** S6-P13, S6-D18-1 to S6-D18-5 and S6-P14 to S6-P16. The guard can still miss a pair of hard steps a little closer than 2 s at an address or 1 s in the room, where it and the checker date them differently. These are misses of the hard-step rule. The swing limit is a separate rule, and none of the findings involves it. The suggested design treats a hard step's date as a range, counted once, which should also end the refusals the border dates cost today (ADR 0016, Consequences).
- **S5-P1 (High, open):** unchanged, for the same stage.
- S6-S16-5, S6-R10, S6-S6 and S6-D10 stay as logged.
- `pnpm mutate` on the new `src/safety/rate` code, and the 57 mutants from Stage 5 that only the old checker killed.
- The hardware-day list in `docs/research` gains nothing from this stage.

## Stage 7 (visualiser engine: light and colour), merged

Branch `stage-7-visualiser`. ADR 0017 records what was built, the choices ADR 0008 left open, and three differences from the approved plan. What is in it:

- `src/light`, pure: the scene and its validator, geometry with portal visibility, the edge integral for direct light, the mesh, form factors and solve, the lightmap, tape and cover data, the frame, the probe, the camera, the cache checks and the light worker's protocol. `src/light/colour` holds the colour pipeline.
- `src/workers/light.worker.ts`, and the second worker URL in the policy file.
- `src/ui/visualiser`: the three.js renderer and its shaders, the solver manager and the drive mapping. `src/ui/pages/Visualiser.svelte` is the page, sixth in the rail (Alt-6).
- `src/store`: preferences version 3 and `light.ts`, the cache's store.
- `tools/reference` (the reference path tracer and `pnpm reference`), `tools/perf` (`pnpm perf:solve`) and `e2e/perf` (`pnpm perf:frame`).
- three.js 0.187.0 is installed. The entry chunk is 250 kB, with three.js and the light core in lazy chunks.

Stage 7 shows one fixed hallway from one fixed camera: tape A in a skirting slot on the left and tape B in a flush channel on the right. Stage 8 adds the editors, the cameras and the A/B view.

Measured on an Apple M1 Pro:

- Frame: about 3.1 ms with six mounts, all lit, at 1440 by 900 in steady state, against 4 ms. A single frame drawn from an idle GPU takes 5 to 8 ms.
- Solve: 0.65 s per mount with six mounts (4,348 patches) and 0.73 s for the default scene, against 2 s per mount.
- Against the reference path tracer: direct light within 1% at all 124 points. Indirect light within 5% at 122, with one corner point 8% high and one shadow-edge point 21% high.

Stage close:

- `pnpm verify` passes: lint, the typecheck, the unit and property tests with coverage, the build, and both e2e configs.
- `security-reviewer` passed the stage with follow-ups (S7-M1 and S7-L1 to S7-L5 in `docs/SECURITY_FINDINGS.md`), all fixed. `dali-reviewer` did not run: nothing in `src/dali`, `src/sim`, `src/bus` or `src/safety` changed.
- `pnpm mutate` was not run: it covers `src/safety` and the codec, which this stage did not touch.
- V-ui baselines were rewritten: the rail has a new entry and there is a new page.
- The manual checks in Chrome, Brave, Firefox and Safari are for the owner at review: this session drove Chromium only.

Known gaps, all in ADR 0017:

- No glossy floor term, no tinted surfaces, and tape emission is even with angle.
- Tape and cover data are placeholders. Every cover's haze is assumed.
- The view settings are not in workspace files yet. Stage 8 adds them.
- Bounced light within about 50 mm of an opening's shadow edge is smoothed over one 12.5 mm patch.
- The frame budget is met with a thin margin.

## Stage 8 (hallway, mounts and tapes), merged

Branch `stage-8-hallway`. ADR 0018 records what was built and two differences from the approved plan. What is in it:

- `src/light/scene.ts`: a mount binds to a short address, 0 to 63, in place of a bench unit. `src/ui/visualiser/drives.ts` reads each driver's drive by address.
- `src/light/setup.ts`, pure: the set-up (a scene and its links), every edit as a function that returns the new set-up or a reason, five presets with their drawings' data, finishes and tapes with their basis, and `parseSetup`.
- `src/light/camera.ts`: walk, orbit and close-up views, the presets down the hall and at a wall, moves by key and wheel, and `keepInside`.
- `src/light/saved.ts`: the stored `visualiser` record and the workspace file's form of the set-ups, loaded only by the Visualiser and Settings.
- The Visualiser page: the camera bar, the A/B view, the mounts card with presets, the hallway card, and the mount editor in the inspector.
- Workspace files version 3, with set-ups A and B and the view settings. Version 2 files migrate.
- e2e: `mounts.spec.ts`, `ab.spec.ts`, set-ups in `import.spec.ts`, the prediction label and no-driver note in `server/modes.spec.ts`, and ten new V-hallway pictures.

Owner decision in planning: a mount binds to any address, but no simulated drivers are added. A mount on an address with no driver draws unlit and says so. Extra drivers wait for Stage 9. This is a recorded gap against R14.2's "simulated only" wording.

Measured on an Apple M1 Pro:

- Solve: 0.37 s per mount for the default scene (2,520 patches) and 0.65 s per mount with six mounts (4,348 patches), against 2 s per mount.
- Frame: a median of 3.10 ms with six mounts, all lit, at 1440 by 900 (`pnpm perf:frame`: 2.82 to 3.26 ms over five runs), against 4 ms. Unchanged from Stage 7. The A/B view draws two half-width pictures, so about as many pixels as one.
- The entry chunk is 253.45 kB against its 256,000 byte budget.

Stage close:

- `security-reviewer` passed the stage with follow-ups (S8-L1 to S8-L5 and S8-I1 to S8-I4 in `docs/SECURITY_FINDINGS.md`), all fixed or noted. The main one: an edit cleared the bounced light until the solve came back, so fast clicking dimmed and restored the picture several times a second. The picture now holds until the new light is ready and changes at most once a second. `dali-reviewer` did not run: nothing in `src/dali`, `src/sim`, `src/bus` or `src/safety` changed.
- V-ui's Visualiser baseline was rewritten for the new page.
- The manual checks in Chrome, Brave, Firefox and Safari are for the owner at review.
- The first CI run on the PR ran out of its 30 minutes in the preview e2e, at test 49 of 50, with nothing failed. `main`'s run after the Stage 7 merge had hit the same limit. The repo is private, so its runner has 2 cores and Playwright uses one worker. Each e2e test waits about 12 s for the simulated bus's scan at start, which runs at DALI speed. In one job the suite took 35 to 40 minutes, with coverage alone taking 12.7 to 18.5. CI now runs it in two jobs at once: `checks` (lint, typecheck and coverage) and `e2e` (server tests, build and both e2e configs). The second run also timed the A/B test out in its 20 turns of B on and off. That part is now a test of its own, with 4 minutes for each A/B test, and it now fails when the fix for S8-L3 is taken out.

Known gaps:

- No simulated drivers beyond the bench's two addresses (R14.2), until Stage 9.
- The tape list holds only the three researched tapes. No other density is offered.
- The floor's finishes are placeholders, and surfaces are neutral and matte.
- The manual checks in Chrome, Brave, Firefox and Safari are for the owner at review: this session drove Chromium only.

## Stage 8b (rate guard), merged

Branch `stage-8b-rate-guard`, on Fable as planned. The owner approved ADR 0019 on 2026-11-20 and the build followed. Where it stands:

Built:

- **One grid.** The trace checker records on the rule's grid: every whole 25 ms of the clock, every breakpoint of every unit's plans and 0.001 ms before each. The guard predicts on it (`src/safety/rate/trace.ts`).
- **Readings and ranges.** `src/safety/rate/legs.ts` is rewritten. A trace is read as the rule reads it, and again with the guard's margins on that grid and on grids 8 ms and 17 ms out of step. United, a hard step's date is a range that counts once, and `guard.ts` measures the window between the nearest ends of two ranges. The Stage 6 border dates and their constants are gone.
- **Gear in an unknown state** (S6-P16): the hard step of a change to it is a range to the end of its longest fade. An OFF, a scan that finds it at rest, or a scan that finds no gear ends the range.
- **S5-P1**: a scan makes DT8 gear's colour unknown, and on hardware no level goes to DT8 gear until its colour is set. A level then waits for that colour's fade. The engine's Apply sends the colour first and the level after. Lowering the ceiling switches such gear off.
- **S8b-1 (new)**: a scene recall on DT8 hardware gear had the same fault with the colour known. It goes only with no fade time. This is stricter than the ADR as approved and is the owner's to relax.
- **S8b-2 (new, open)**: with the checker's grid out of step, the guard missed about 1 in 2,000 flagged traces in an aimed sweep. On the rule's grid it missed none. For the owner.
- All nine findings the stage was to close are closed, each noted in its row of `docs/SECURITY_FINDINGS.md`. S6-P15 was a dating fault.
- Three of the four refusals ADR 0016 listed are gone. The one for a movement 0.66 to 0.7 s after the last span stays.
- No branch of `legs.ts` or `trace.ts` is reached only by the property tests: the unit tests alone reach every branch the whole suite does. What is left uncovered is fallbacks the type checker asks for.

- **The first review** (both reviewers, 2026-11-20) failed the stage as first built. Its findings, S8b-H1 to S8b-I3 and S8b-D1 to S8b-D10 in `docs/SECURITY_FINDINGS.md`, are fixed or logged there. S8b-D4 and S8b-D7 have no row of their own: they are S8b-M1 and S8b-M3. The largest fix is S8b-D2: on hardware no level command other than OFF goes to an address that has not been scanned, to gear with no short address, or to a group or broadcast while the inventory is stale. That reverses part of ADR 0016.
- **Mutation** (`docs/MUTATION.md`, "Stage 8b: the rate guard"): 92.01% on `src/safety/rate` and 83.19% on the lines of `governor.ts` the stage changed. All 244 survivors are grouped with reasons, and the 57 from Stage 5 are accounted for. The run found test gaps in the colour rule and the unknown-gear events, closed with 26 governor tests. None of them found a fault.
- **Two `PROP_RUNS=1000` passes** with fresh seeds found nothing: `PROP_SEED=145527754` and `PROP_SEED=2050962690`, 64 properties each.
- **The second review** (both reviewers, 2026-11-20) failed the stage again. The earlier fixes held and the dating is sound. Both found new ways round the colour rule, reproduced on the bench at the default limit. Fixed: S8b-R2-H1, -H2, -D3, -L1 and, in part, -M1 and -L2. **Open: S8b-R2-D1 and S8b-R2-D2, both High.**
- Those two passes were run before the second review's fixes and say nothing about its findings: the generators then never made a real bench whose colour differs from the shadow's (S8b-R2-L2). They were run again on the closing build: see the end of this section.

- **Amendment 1 to ADR 0019** (approved 2026-11-21) is built: on hardware the colour of DT8 gear is never known, a level needs an ACTIVATE first, and an address whose level becomes known stays unknown for 2 s after. It settles S8b-R2-D1 and S8b-R2-D2. A new aimed property fails on the old rule within 205 cases and passes on this one.
- **The third review** (both reviewers, 2026-11-21) failed the stage again with three more Highs, S8b-R3-1 to S8b-R3-3, and three Mediums, all on the Hardware target and all reproduced. Two were older than this stage.
- **Amendment 2 to ADR 0019** (approved 2026-11-21) is built: on Hardware and Both the shadow allows nothing. Every light change to any gear is its own leg and hard step, one address changes at a time, a colour changes only with no fade, and the addressing commands forget every address. It closes S8b-R3-1 to S8b-R3-8. The reviewers' reproductions are fixed cases, each failing on the rule before. The aimed property, widened as the review asked, fails on amendment 1's rule within 21 cases.

- **The fourth review** (both reviewers, 2026-11-21) failed the stage again, on narrower ground. Fixed: S8b-R4-1 (fade settings only as read back), S8b-R4-2 (one lost presence reply) and S8b-R4-D2 (no group or broadcast light change but OFF). Not built: S8b-R4-D1, a faded level on gear with a red channel.
- **The owner's closing position** (2026-11-22, in ADR 0019): the reviews' findings come from the simulator standing in for drivers nobody has had on a bench. The answer is to find out what the hardware does and bring the simulator into line, not to add rules against guesses. The stage closes with the dating fix, with amendments 1 and 2 as a holding position for Hardware and Both, with no further rule, and with the open findings logged for hardware day.
- **The hardware-day plan** is `docs/TEST_PLAN.md` section 10 part 8 and step 7 of Stage 12 in `docs/STAGES.md`: read back the driver's colour, temporary colour, level and fade settings, time its fades, try the faults, correct the simulator's profile, then relax each hardware rule a read-back supports by its own ADR.
- **The closing review** (both reviewers, 2026-11-22): both **signed off**, with follow-ups that are fixed or in the hardware-day plan (S8b-R5-1 to S8b-R5-12). The fourth-round fixes hold, nothing regressed in the simulator target, the guard and the checker still match and share no code, and the findings log is honest.

Known gaps, all on the Hardware and Both targets, which nothing uses until the hasseb arrives:

- The holding rules refuse too much: no colour fades, no group or broadcast levels, one change about every 2 s to an address, and the ceiling counts colour gear as every channel full.
- S8b-R4-D1 (High): a faded level on gear with a red channel can make three legs where the guard counts one. Closed in Stage 11 by one more holding rule (ADR 0022).
- S8b-R4-3 and S8b-R3-9 (Medium, open): a scan ends a range on the fade-running bit, which the DA5-L may not set.
- S8b-R4-4 (Low, open): DAPC 0 with a fade time is refused for good on hardware. OFF works.
- S8b-2 (Low, open): out-of-step grids.
- The rest are in `docs/SECURITY_FINDINGS.md` under the third and fourth reviews, marked for hardware day.
- Mutation: the score in `docs/MUTATION.md` is from before the reviews. The colour rule and the unknown-gear events in `governor.ts` were rewritten after it and have unit tests and no mutation run.
- Follow-up: no test pins which of two hard steps the RESET pair keeps.

**The closing `PROP_RUNS=1000` passes** (2026-11-22, on the closing code: only docs changed after) found nothing: `PROP_SEED=2038634064` and `PROP_SEED=334024647`.

## Stage 9 (scenes, sequences and effects), merged

Branch `stage-9-scenes`, on Fable by the owner's choice. ADR 0020 holds the plan the owner approved on 2026-11-22, the four decisions made in planning, what was built and how it differs from the plan. What is in it:

- **Looks and slots (R5.1 to R5.3).** `src/design`, a new pure folder. A look is a level, a colour and an optional fade. The slot map records which look was written to which of a driver's 16 slots, with the level and colour written. `src/engine/scenes.ts` stores, reads, removes and recalls as jobs through the governor. A slot is verified by the level the driver reads back, and a stored colour is marked "assumed". The Looks page (Alt-7).
- **Sequences (R5.4 to R5.6).** `src/design/plan.ts` uses one driver fade where one fits a step and chains fades where none does (25 minutes is 16 and 9). `src/engine/dryrun.ts` checks a plan on a copy of the bench with a governor of its own, and `src/engine/runner.ts` is the one run loop for the check and the run. Four built-in sequences, the preview of every change and frame, Check, Run, Stop, and the CSV and JSON export. The Sequences page (Alt-8).
- **Effects (R4).** The ten effects of SPEC R4.1 in `src/design/effects.ts`, with settings as sliders, frames a second for each address and the share of the bus. The Effects page (Alt-9).
- **Simulated drivers beyond the bench's two (R14.2).** Up to four, added on the Devices page, on the Simulator target only.
- **Workspace files version 4** and preferences version 4, each with a migration.
- **Background timing (S5).** A run holds the wake lock and the unload guard. Its report says how close to its planned end it finished, how late its latest change went out, and the time by the wall clock when the page was paused.
- **The entry chunk** is about 239 kB of its 256,000 bytes. Devices, the Visualiser and the three new pages load in one chunk when first opened, and the worker's checks on page messages are in `src/engine/protocol-in.ts`.

On Hardware and Both nothing in ADR 0019 is relaxed. The governor refuses most of what sequences and effects send there, and the pages say so.

Stage close:

- `pnpm verify` passes:
  - lint and the typecheck
  - 3,168 unit and property tests and one marked as failing on purpose (S9-P1), at 98.47% line coverage and 92.04% branch coverage on the pure core
  - the build
  - 61 preview e2e tests and 18 against the server's fake
- `security-reviewer` **failed** the first build on S9-H1: a check could hold the bus worker for seconds, and Panic with it. That is fixed and tested, with its seven other findings, and its re-review **passed with follow-ups**. `dali-reviewer` **passed with follow-ups**: no path round the governor and no protocol error. Its findings on two-tone, the fast fade time, colour temperature limits, sunrise, the slot map and the store are fixed. Both reviews are in `docs/SECURITY_FINDINGS.md`.
- `src/safety` was not changed, so `pnpm mutate` was not run.
- P-plan and P-effect ran at 120 cases each once, on a loaded machine. P-plan found S9-B1 and S9-P1. P-effect ran out of its time limit there, with no fault found in the cases it ran. A 1,000-case pass of this file takes about 3 hours and was not run.
- V-ui baselines for the three new pages and for Devices were not written: `pnpm e2e:visual` is by hand, for the owner's machine.

- CI on the Stage 9 PR ran out of the `e2e` job's 40 minutes with nothing failed: the 61 preview tests took 34.2 minutes on the runner's one worker, and the server's 18 were cut off at the ninth. The PR was merged with that job cancelled. CI now runs the end-to-end tests as two jobs at once, `e2e` for the preview tests and `e2e-server` for the server's tests and its pytest suite. The preview job has about 5 minutes to spare, so the next stage that adds preview tests has to split it again or speed the start-up scan.

Open, for the owner:

- **S9-P1 (open):** five transactions a person can send that the governor allows and the trace checker faults, found by P-plan. `dali-reviewer`'s analysis is that the checker follows S3.1 as written, the guard misses the leg because it reads a limited history, and the light made one swing at under 3%: not a hazard, and the fix is to the wording of S3.1 by ADR. `security-reviewer` rates it Medium. It is saved with a test that is marked as failing on purpose.
- **S9-T1 (open):** a run depends on the bus worker staying awake and cannot tell when it has not. In the desktop app's browser pane, hidden, a 30-minute run was 7 minutes in after 42. On hardware the server would end the session and switch the lights off. Whether a run should follow the wall clock, stop when late, or live in the server is a change to ADR 0010.
- **The hidden-tab check by hand** (`docs/TEST_PLAN.md` section 7) in Chrome and Brave. No test can hide a tab, so S5.3 is proved only as far as the app's side.
- S9-D3, S9-D5, S9-D10 and S9-D12 wait on hardware day: how the driver fades to off, the order of the RGBWAF channels, whether a colour follows the fade, and what a colour of 0xFFFF does.

Known gaps:

- No console commands for looks, sequences or effects. Stage 10's switch mappings call the engine's `sceneRecall`, `runDesign` and `stopRun`.
- The rail is full at nine pages, so Stage 10 has to decide where Switches goes.
- Extra simulated drivers use the default profile settings.
- Breathe is a triangle wave. A stopped effect leaves each light where it was in its cycle.
- The manual checks in Chrome, Brave, Firefox and Safari are for the owner at review.

## Stage 10 (switchgear), merged

Branch `stage-10-switchgear`. ADR 0021 records the design. What is in it:

- `src/switch`: the part 301 button machine, presets for the three families, the controller, LED rules, the plate schema and pure edits. Pure, in the boundary and coverage lists.
- The engine runs plates in the bus worker with the source `switch` through the governor. `switchPlates` and `switchInput` are checked in `protocol-in.ts`. Panic, a latch and a target change let go of every button.
- The Switches page (Alt-0), plates, mapping editor, timers and filter, in the one lazy chunk. Plates are kept in the design record and in workspace files version 5.
- Beckhoff's timer ranges were re-read and match. The default event filter is still unconfirmed.
- CI runs the preview e2e tests as two shards.

Stage close:

- `pnpm verify` passes: lint, typecheck, 3,210 unit and property tests, the build, 65 preview e2e tests (3 new, E-switch) and 18 against the server's fake.
- `src/safety` was not changed, so `pnpm mutate` and `dali-reviewer` were not run. `security-reviewer` **passed with follow-ups**; S10-M1 and S10-M2 (Medium) and the Low findings are fixed or logged in `docs/SECURITY_FINDINGS.md`.
- Not checked: a real touch device, and the visual baseline for the new page (`pnpm e2e:visual` is by hand).

Known gaps: no console commands for plates; zencontrol's own timings and first-hold direction are unconfirmed; the stored tree nesting limit is now 10.

## Stage 11 (hardening, independent review, going public), done

Branch `stage-11-hardening`, on Fable by the owner's choice (the plan said Opus), reviewers included. Three decisions the owner made in planning on 2026-11-26: close S8b-R4-D1 with a holding rule, run the reviewers on Fable, and make the repo public before tagging v0.1.0, because a build provenance attestation needs a public repo on this account's plan.

What is in it:

- **ADR 0022.** On Hardware and Both, colour gear takes a level only in one moment: with every fade setting read back as 0, never by UP, DOWN or the continuous commands, and never in a DAPC sequence. It closes S8b-R4-D1, the last High finding. The Simulator target changes in one way only: after an address move it forgets the colour features and groups read of that address until a rescan (S11-29, from the DALI close review).
- **Read-backs (S11-1).** On hardware a scan starts from nothing read, a lost reply leaves nothing read, and an address move forgets what was read of every address. Found by both reviewers.
- **The whole-repo review** against the threat model, and the threat model walked row by row. Both are in `docs/SECURITY_FINDINGS.md` under Stage 11 (S11-1 to S11-32).
- **Fixes from it:** no CORS headers from the preview and dev servers, a repeated Host or Origin refused cleanly, a stop that could not reach the hasseb sent when it is back, Stop and Ctrl-C ending an Apply's wait, clearer refusal words, a warning and a 2 s pace in `tools/first_light.py`.
- **Supply chain.** Four development tools updated (vite 8.3.8, typescript-eslint 8.72.2, prettier 3.10.1, eslint-plugin-svelte 3.24.1). `pnpm audit` reports minimatch only, as before. Licences checked across all 350 packages. All nine action pins checked against their tags. `pnpm sbom:all` writes CycloneDX SBOMs for the app and the server with no new dependency. `THIRD_PARTY_NOTICES.md`. Dependabot watches the Python pins, and CodeQL has a Python leg.
- **The release.** `.github/workflows/release.yml` and `tools/release/pack.sh`: a `v*` tag builds the archive, the SBOMs and `SHA256SUMS`, attests each file and publishes. The publish job skips while the repo is private. Version 0.1.0 in `package.json`. The README is rewritten, with steps to build from source and to verify a release.
- **The history.** Every commit on every branch on GitHub uses a noreply address, and no secret, machine path or personal detail was found in `git log -p --all`. S0-L7 is closed.

Stage close:

- `pnpm verify` passes at `7509a9d`: 3,224 unit and property tests with 1 expected failure (the saved S9-P1 case), 98.1% lines and 91.65% branches on the pure core, 65 preview e2e tests and 18 server e2e tests. The server's pytest suite: 1,394 passed, 4 skipped.
- `PROP_RUNS=1000 pnpm test:prop` passes on the finished tree with seed 734157876 (72 properties in 24 files, `design.prop.test.ts` left out as in earlier stages).
- `security-reviewer` on the whole repo: **pass with follow-ups**. `dali-reviewer` on the governor change: **pass with follow-ups**. Both ran again on the fixes and both ended on **pass with follow-ups**. Every finding is fixed or logged, and no High or Critical is open.
- The last governor fixes (`7509a9d`, from the DALI close review) have had no further independent review. Each makes the governor stricter and each has a test.

After the merge, on 2026-11-26:

- The repo is public, with secret scanning, push protection, private vulnerability reporting and Dependabot alerts on.
- Two rulesets with no bypass: `main` needs a PR and the four CI checks (`checks`, `e2e (1/2)`, `e2e (2/2)`, `e2e-server`) and refuses force pushes and deletion; `v*` tags cannot be moved or deleted once made.
- One CI failure before the merge, cause not found: the Both leg of the Visualiser modes test in `e2e/server/modes.spec.ts` saw no light 15 s after a `tc` command on a slow runner. It passed 6 times locally and on the next CI run. The test now waits for the console's answer first, so a repeat shows the reason. The same test ran about 7 s slower in CI on the stage branch than on `main` before it, which is not explained.

- CodeQL's first run found nothing in the TypeScript or the Python. Secret scanning has no alerts.
- v0.1.0 is published with four files. Checked from a fresh download by the README's steps: `shasum -a 256 -c SHA256SUMS` passes, `gh attestation verify` passes for the archive and both SBOMs, and fails for a wrong tag and for a file with no attestation. The archive's `COMMIT` names `8d66815`.
- `main`'s own CI run on `8d66815` failed once before the tag: three property tests in `ceiling.prop.test.ts` and `rate-console.prop.test.ts` hit their 120 s limit on a slow runner, with no counterexample (the test step took 434 s against about 255 s). A rerun of the job passed and the tag followed. These tests run at about 90 s each on a normal CI run, so the margin was thin. It happened again on the next PR, so the floor of the property tests' time limit went from 2 minutes to 5 (`tests/harness/gen.ts`). Why some runners are 1.7 times slower is not known.

Not done, and why:

- **The release workflow** ran build only by hand on `main`, then in full from the tag. That was the first run of its attest and publish steps, and it passed.
- **The workflow lockfile** (S11-14) needs the `gh actions-lock` extension installed, which is the owner's call.
- **A byte-for-byte match** between a local build and CI's is not shown. The server SBOM matched CI's. The app SBOM did not, and the cause is not found (a guess: platform packages). The archive was not compared: the local machine has no GNU tar.
- `pnpm mutate` was not run in this stage, though `src/safety` changed. It is the first thing owed on the governor's new lines.

Open, none High: S9-P1 and S9-T1 (for the owner), S11-11, S11-13 to S11-16, S11-25, and the hardware-day items.

## Between stages: console help and explain, done

Branch `console-help-explain`, on Fable, at the owner's request on 2026-11-26, after v0.1.0. It is outside the numbered stages and was closed as a stage is. Stage 12 is unchanged but for one new checklist item.

What is in it:

- **Help for DALI commands.** `help <name>` answers for all 137: what the command does, its frame and reply, the registers it uses, send-twice, what the governor does with it, and an example. `help dali` lists them by group, `help -k <word>` looks a word up, and `help hardware` lists the holding rules. Only the sentence saying what a command does is written by hand. The rest is built from the command table and the governor's rule table.
- **`explain <line>`.** What a line would send, as typeable commands and frames in hex, with nothing sent. It runs the console's executor on a host that cannot act, and the engine compiles each intent in place of submitting it. It does not ask the governor. It covers `level`, `off`, `on`, `tc`, `rgb`, `fade`, `scene`, `group`, `query`, `raw` and DALI commands by name, and a script may not use it.
- **A fix to v0.1.0 (SH-1).** `help constructor`, `query 0 constructor` and `target constructor` are turned away as unknown words.
- **The help text is a chunk of its own**, loaded when help is first asked for, so the entry chunk stays within its budget (236 kB of 250 kB).

Close:

- `pnpm verify` passes: 3,264 unit and property tests with 1 expected failure (the saved S9-P1 case), 98.18% lines and 91.9% branches on the pure core, 66 preview e2e tests and 18 server e2e tests.
- `security-reviewer` on the diff: **pass with follow-ups**. SH-1 to SH-9 are fixed and logged in `docs/SECURITY_FINDINGS.md`. The fixes, and the move of the help text to its own chunk, were made after the review and have not been reviewed again.
- `src/safety`, `src/dali`, `src/sim` and `src/bus` were not changed, so `dali-reviewer` and `pnpm mutate` were not run.

Not done, and why:

- **The descriptions are not checked against IEC 62386**, which is paywalled. They are written from the public sources in `docs/research/dali.md`. 24 of the 137 describe commands those notes name without describing, and help says so on each.
- **`explain` gives no verdict from the governor**, only the clamp to the ceiling. A verdict without side effects needs a change in `src/safety` and its own review.
- **`explain` does not cover `scan`, `profile apply`, `cap`, `panic` or `target`**, whose frames the engine builds as it goes.
- **Not tried on hardware.** The test plan's section 10 has an item for it.

## Stage 11b (user documentation), done

Branch `stage-11b-manual`, on Fable, added at the owner's request on 2026-11-27 after v0.2.0 and before hardware day. The owner chose our own Markdown renderer with no dependency, scripted screenshots with callouts, hardware chapters written now and marked, and a generated reference for every DALI command. The owner read a sample (the viewer, the safety reference and the first guide chapter) before the rest was written.

What is in it:

- **The manual**, in `docs/manual/`: a guide of 14 chapters, a reference of 11 pages, and three pages generated from the app's own tables (keys, console commands, all 137 DALI commands). About 19,000 words by hand. Plain Markdown in a fixed subset that reads as it is on GitHub and in Obsidian.
- **The viewer.** A Manual page, opened with F1, from the foot of the rail or with `manual [<page>]`: contents, search, previous and next, and "Put in console" on each console line. Our own parser makes a tree, never HTML. The text is a chunk of its own (242 kB), and the entry chunk is 237 kB of its 250 kB.
- **Pictures.** 26, taken by `pnpm manual:shots`, which follows each guide chapter's steps in the simulator and adds numbered callouts.
- **Tests that hold it to the app.** Generated pages fresh; links and pictures resolve; every console line and script parses; the subset and the writing rules; table rows whole; hardware marks match the ledger.
- **The hardware ledger.** Eight statements that rest on untried hardware, each with its pages, the part of the test plan that settles it, and what to change. Stage 12 has a step to walk it.
- **Fixes to the app found on the way:** Settings showed a stale list of keys, and now shows the list the manual is built from. `help scripts` left `manual` out of the commands a script may not use. A held Enter no longer runs a console line.

Close:

- `pnpm verify` passes: 3,298 unit and property tests with 1 expected failure (the saved S9-P1 case), 98.17% lines and 91.88% branches on the pure core, 67 preview e2e tests and 18 server e2e tests.
- `pnpm manual:shots` passes: nine chapters' steps in the simulator, 26 pictures. It was last run before the review fixes, which changed no pictured page.
- `security-reviewer` on the diff: **pass with follow-ups**. SH2-1 to SH2-7 are fixed or accepted, in `docs/SECURITY_FINDINGS.md`.
- A second agent checked every hand-written page against the code. Its corrections are in the pages (SH2-8 to SH2-10 and about thirty smaller ones).
- The fixes for both reviews were made after them and have not been reviewed again.
- `src/safety`, `src/dali`, `src/sim` and `src/bus` were not changed, so `dali-reviewer` and `pnpm mutate` were not run.

Found while writing it, and not fixed:

- **The `rate` unlock has nothing to unlock.** It is accepted, but no control then sets the swing limit to 2 or 3, so the limit stays at 1: the governor uses the limit that was set, and nothing sets it. The manual says so. The owner left this for hardware day (2026-11-27).
- **The top bar's bus figure does not fall when the bus goes idle.** It shows the value from the last change. The owner accepted this as it is (2026-11-27).
- **`first-light` does not run on hardware** (S8b-R5-10, open before this stage). The manual gives the checks by hand.
- **Switch plates:** the spec said 16 and the code allows 8 (SH2-11). The owner chose 8 (2026-11-27), and the spec now says 8.

Not done, and why:

- **The manual has not been read in Obsidian as drawn.** The owner checked `docs/manual/README.md` on GitHub on 2026-11-27 and it draws correctly. The files are in the subset both draw, and the tests hold them to it.
- **The pictures can be re-taken only on the reference laptop,** since fonts differ on Linux.
- **Prose can go out of date without a test failing.** The tests catch a console line, a link, a picture or a generated table that no longer matches, not a sentence.

## After Stage 11b

- **Development tools updated** (PR 29, 2026-11-27): fast-check 4.10.3, typescript-eslint 8.73.0 and prettier-plugin-svelte 4.2.0, which re-laid 28 Svelte files with no change to what they draw. Not in a release: v0.3.0 was built before it.
- **The spike branch is a tag.** `spike/stage-2-stack` was deleted, and its one commit, `9730a32`, is kept as the tag `archive/spike-stage-2` (ADR 0002 cites that commit).

## Stage 12 (hardware day), merged

Branch `stage-12-hardware-day`, on Fable by the owner's choice (the plan said Opus). The owner runs it in two passes: first with no tapes connected, then with them. Started 2026-12-22.

Decided by the owner before the stage: the WebHID transport is dropped, because a bench computer (a Raspberry Pi) will run the server. A stage after this one adds the Pi, LAN access and a bridge to an ENTTEC OCTO. Its ADR will replace the loopback-only and SSH parts of ADR 0003.

Pass 1 so far, with no tapes. These are raw findings, not yet written into `docs/research`:

- **The hasseb, part 1.** 04CC:0802, vendor string "hasseb", no product or serial string, device version 1.00, full speed. Report descriptor `0600ff0901a101150026ff007508950a09018102950a09019102c0`: usage page 0xFF00, usage 1, no report ID, 10 bytes in and 10 out, polled every 32 ms. Firmware 2.3. About 28 to 31 idle reports a second, each `aa 00 00 00 03 00 ...`.
- **The version reply carries sequence number 0,** whatever the request carried. The server waited for its own number and so would never have attached. Fixed in `server/hasseb.py`, with the fake and a test changed to match.
- **Transmission reports do echo the sequence number.** A reply has status 2 and length 1 in byte 4 (not 8). An empty address gives status 1.
- **Connecting the app writes the safety profile** (MAX LEVEL, POWER ON LEVEL, SYSTEM FAILURE LEVEL) before part 2 can read them. `tools/read_as_shipped.py` reads the drivers first, with queries only.
- **Both drivers, as shipped,** at addresses 0 and 1: device types 6 and 8, part 102 version 2.0, status 164 (lamp on, reset state, power cycle seen), actual level 254, physical minimum 1, MIN 1, MAX 254, POWER ON 254, SYSTEM FAILURE 254, fade time 0 and fade rate 7, extended fade 0, no groups, every scene MASK, standard dimming curve, fast fade 0 with a minimum of 1, automatic activation on, colour temperature limits 160 to 400 mirek with the physical limits the same, no assigned colours, firmware 2.1 and hardware 1.0 in memory bank 0.
- **Driver A (C2)** reports colour type features 2: Tc only. Its colour is 400 mirek.
- **Driver B (C5)** reports colour type features 98: Tc capable and three RGBWAF channels, not five. Its colour is 304 mirek, its RGBWAF values all read 255 (MASK), and RGBWAF control reads 192.
- **Speed.** The script's 487 frames took 96.5 s: about 200 ms a frame, far slower than the simulator assumes. Part 3 has to find out why before anything is tuned.

- **Part 3, timing.** The hasseb reports on a 160 ms cycle, five of its 32 ms USB polls. A single frame's report comes 121 to 173 ms after the write, whether a command, an answered query or an empty address. A send-twice frame's comes a cycle later, 294 to 323 ms. Throughput with every frame confirmed is 6.3 frames a second, and the server's 20 ms gap does not change it.
- **No report for a frame marked "no reply expected".** The server waited for one on every frame, so every command would have timed out. Fixed: the server asks for a report on every frame, and the fake is silent as the real unit is. A command sent with no report can be followed at once, but 1 of 175 was lost or late in one test.
- **The server's 250 ms limit was shorter than a send-twice report.** The safety profile stopped on A0 at its first run. Fixed: 0.4 s for a single frame and 0.7 s for a send-twice frame.
- **The firmware can lock up.** Send-twice frames written back to back with no gap lost reports, and after that the hasseb took frames and reported nothing, the firmware version included, until its USB was replugged. The server waits for each report and then 20 ms, and those runs were clean.
- **The server crashes as it exits on macOS** (segmentation fault, exit code 139), after the stop has been sent. Not fixed yet.
- **The app on hardware.** After the fixes the owner connected in Chrome: the scan found A0 and A1, the safety profile was written and read back, and the top bar showed 2/2 verified. MAX LEVEL reads 219 on A0. A send-twice command stores on the DA5-L.
- **POWER ON LEVEL 0 works.** The DA5-L accepts 0, keeps it through a power cycle of 10 s, and comes up at level 0.

Pass 2, with the tapes, so far:

- **First power-up with tapes:** both stayed dark.
- **Tape A (C2):** `tc` at 2700 K, 6000 K and 4000 K at 10% did as asked, and `off` was at once. Tape B stayed dark throughout.
- **Tape B (C5) has two colour types that exclude each other.** Colour temperature drives the two whites. SET TEMPORARY RGB DIMLEVEL with ACTIVATE drives red, green and blue, each on its own channel in that order, and puts the whites out. Colour status then reads 128 (RGBWAF active). SET TEMPORARY WAF DIMLEVEL changes nothing. A `tc` puts the colours out and brings the whites back. So in C5 the whites and the colours cannot be lit together.
- **The app drives an address one way only** (SPEC D2, `chooseDrive`): `rgb 1 ...` is refused with "A1 does not report RGBWAF channels", because the driver also reports Tc. The governor allows the DALI commands by name. To fix in this stage.
- **A reply's note looked wrong (it was not, see the fixes below):** `tc 1 3000K 10%` says "clamped: Level lowered so the colour mix stays under the ceiling" and shows the level asked for, 170.
- **Scripts page:** after Run, the keyboard focus stays on the Run button, so Enter at a pause tries to run the script again. Running a script should move the focus to the console (the owner's request).
- **The four stops work on real light:** the Panic button, Escape twice, closing the tab and Ctrl-C on the server each put the tape out at once, and the reconnect after each worked.
- **The app's hardware check ran on hardware:** every automatic step of parts 2 and 3 finished and agrees with `tools/read_as_shipped.py`. The app measures 6 commands and 6 queries a second. Unplugging the hasseb left the tape at its level, the app named the fault, and it found the hasseb again when replugged and asked the lights question again. A power cycle with tapes on showed no flash. Not run yet: `p2-store-tc-limit`, `p3-store-gear-features`, `p4-power-on-colour`, `p4-max-below-level`, `p4-panic-in-flight`.
- **The check's wording misled the owner:** the restore text of `p4-system-failure-fade` says "Write the safety profile again", which reads as the check's own step of that name. It should name the button at the top of the Devices page.
- **A lost bus changes the colour.** With SYSTEM FAILURE LEVEL 255 the level holds, but tape A went from 167 mirek to 400 mirek, its warmest, when the bus supply was pulled, and stayed there. The driver keeps a failure colour of its own, 400 mirek as shipped, and the profile never sets it.
- **Storing 65535 as the failure colour fixes it.** SET TEMPORARY COLOUR TEMPERATURE with DTR0 and DTR1 at 255, then SET SYSTEM FAILURE LEVEL 255: after that the bus pull left tape A at 167 mirek and level 170. The profile should do this for colour gear. Done by hand on A0 only so far.
- **Lowering MAX LEVEL pulls the output down at once.** `p4-max-below-level` on A0: level 200, MAX LEVEL 150, read 150 at once and after 2 s. The owner saw a step, not a fade. `maxLowerPullsDown: true` is confirmed.
- **Panic with a send-twice frame in flight keeps the order.** The server's trace shows SET FADE TIME reported, then TERMINATE and OFF. The check records the transaction as dropped and `inFlight: false` although the frame went out, because its read-backs were dropped.
- **A send-twice frame is reported twice,** with one sequence number: once for each copy. The second report's byte 8 holds the second byte of whatever frame was written since. The server moves on at the first report, about 140 ms before the second copy is done. Settings have all stored, so the hasseb queues the next frame, but the server should wait for the second report.
- **After that check step the app refused a colour change on A0:** "its fade settings have not all been read back". Panic had dropped the read-back. `fade 0` cleared it. The check should read the fades again after itself, and the refusal should say how to clear it.
- **The power-on colour is kept.** With tape A last at 167 mirek, a power cycle, ACTIVATE and a level brought it up at 370 mirek, the profile's warm colour. The light came on with the level, not the ACTIVATE.

Fixes made after that bench session, each with tests, not yet tried on the bench:

- **Server:** it waits for a send-twice frame's second report, and closes the hasseb before it exits (for the macOS crash).
- **Safety profile:** it stores 65535, "no change", as the failure colour on gear that reports Tc. The simulator applies a stored failure colour at failure level 255, as the driver does.
- **Tape B both ways (ADR 0025):** `takes()` lets an address take any colour control its gear reports, so `rgb 1` works from the console and the engine. The simulator's C5 as Tc beside RGB lights one side at a time. The mix rule counts such gear as its brighter side.
- **The "wrong" note was right.** On Hardware the ceiling counts a colour driver as every channel full, so tape B's level was lowered, and the reply showed the level asked for. The note now gives the level sent. With the mix rule's change tape B is held to a third of the ceiling (arc 179, about 13%), not a quarter.
- **Bus timing (ADR 0026):** on hardware the scheduler tells the governor a frame arrived when its result came back, and the hardware governor predicts later frames at the hasseb's pace. Nothing is delayed.
- **Small fixes:** Run on the Scripts page moves the keyboard to the console. The fade read-back refusal says how to clear it. The panic in flight step reports `inFlight: true` when the frame had started, and says how to read the fades back. The check's restore text names the Devices page button.
- **Docs:** ADR 0025 and ADR 0026, the measured sections of `docs/research/hasseb.md` and `docs/research/da5-l.md`, SPEC D2, R6.6 and section 9, and the manual's lines on tape B and the ceiling.

Reviews at the close of this work: `security-reviewer` passed it with follow-ups (no critical or high, two medium, five low). Fixed: the scheduler now holds to the pace the governor predicts with (M2), the "deaf after RESET" checks use the earliest time a frame can have gone out (L1), `tools/read_as_shipped.py` sends only what is on its list and hides serial numbers by default (L2, L3), the lock-up is in the threat model and the manual (L4), and the server's stop counts any report but a timeout as sent and closes the hasseb for good under the bus lock (L5). M1 is open, below. `dali-reviewer` also passed it with follow-ups (no critical or high, four medium, four low). Fixed: a simulator setting for a stored 65535 while RGB is lit, the reported colour type follows the light, the failure colour is loaded and stored in one transaction, and P-rate now runs through a transport wired as the hardware connection is. Left for the second bench session: whether a store clears the temporary colour. `docs/SECURITY_FINDINGS.md` has every finding as S12.

Left open, for the owner:

- **Panic's OFF through the hasseb: the owner kept TERMINATE then OFF** (2026-12-22, S12-M1). SPEC S4.3, the manual (HW-01) and ADR 0026 state the figures in place of the 100 ms: about 180 ms idle, about 490 ms with a send-twice frame in flight, by the measured delays. Timing it on the bench is still to do.

- **The simulated bench is the measured C5** (2026-12-22, ADR 0025 amendment 1). The owner confirmed the drivers stay in C2 and C5. Tape B's simulated driver reports colour temperature beside three channels and lights one side at a time, and the Tc limits are 160 to 400 mirek. The Playground has a "Whites" or "Colours" choice for it, and looks, scenes, sequences and effects take either kind of colour. On the simulator the ceiling counts the side that is lit. `first-light` uses colour temperature for tape B's whites. The five-channel driver stays as `Simulator.benchWithChannels()` for the tests of channel-only gear.
- **5C (five addresses, one for each output) is not built.** It is the only light type that could light white and colour together. The next bench session has a 10 minute trial: switch driver B to 5C at the buttons, run `tools/read_as_shipped.py`, note the addresses it takes and whether MAX LEVEL and POWER ON LEVEL survive, then switch back to C5. If the units have it, it is its own stage, before or after the Raspberry Pi stage.
- **The drivers' Tc limits do not match tape A's whites.** Both drivers report 160 to 400 mirek (2500 to 6250 K). Tape A's whites are 2700 and 6500 K. A driver mixes between its own limits, so asking for 3000 K gives about 3290 K in the visualiser, and would on the bench if the mixing is linear. Storing the tape's limits in the driver (STORE COLOUR TEMPERATURE Tc LIMIT) would fix it. The hardware check's `expert` step `p2-store-tc-limit` tries whether the driver takes that store. For the owner: whether the app should offer to store them.
- **For the next bench session, new:** driver B at a white with fade time 4 s, then `rgb`: a step or a fade (`colourTypeChange`). Masked colours on driver B (test plan part 5).
- **Both reviews of the measured tape B passed with follow-ups** (S12-E1 to E15 in `docs/SECURITY_FINDINGS.md`). Open for the owner: the simulator's physical minimum and three other defaults differ from what the drivers reported (E10), a stored power-on level can carry a full colour mix past the ceiling (E5, older), and on hardware the Playground's side choice follows a shadow that does not know the side (E8).
- **The design pages do not warn** when a sequence or effect needs more than the 6 frames a second the hasseb carries.
- **The manual's hardware ledger has not been walked.** That follows the second bench session.

Still to do in this stage: `pnpm e2e` (the owner's server holds its port), a second bench session (the two `expert` steps, which white is which on tape A, parts 5, 7 and 8, the failure colour on driver B with RGB active, whether a store clears the temporary colour, the exit crash, the fast path with no reports), the walk of the ledger, and the stage close.

## Stage 12b (tape B as C5 or 5C), built, waiting for the bench

Branch `stage-12b-light-type`, on Opus, planned in plan mode and approved by the owner on 2026-12-24.

**The guard.** The owner decided that the guard must not cost lighting performance. The rate guard is replaced by one flash limit: three full flashes a second for each light and for the room (ADR 0028, `src/safety/rate/flash.ts`). The holds, waits, forced steps, fade refusals and the `rate` unlock are gone. On 2026-12-24 the owner decided that the light between two outputs of tape B in 5C counts too, such as the bright moment from one white to the other (S12b-1). Colour sliders in 5C are sent another way, so that they do not wait for it, and a look applied in 5C waits for the limit and is not lost. OFF goes ahead of the looks and scenes that wait, and nothing asked for before it lights a tape again. Each light ends at what was asked of it last (`src/engine/asked.ts`). Those two are new in C5 too. Everything else in C5 goes at the same times as before.

**Tape B as one light (ADR 0029).**

- One setting on Devices, C5 or 5C, with the output order and a note of the PWM frequency. In preferences version 5 and workspace version 6.
- `src/design/fitting.ts` turns a level and a colour into five levels and back. `src/engine/five.ts` folds the five outputs into one light at address 1.
- `src/engine/tape-b.ts` asks the real driver which light type it is in, and holds tape B until it matches the setting.
- In 5C a look can light white and colour together. In C5 the same look shows the nearest colour, with a note.
- Group 15 is the five outputs. Slots hold five levels, which are read back.

**What was found on the way.** Tape B's driver reports each output's place in memory bank 0, location 0x1A. A "no change" colour left waiting in a driver can make a stored look lose its colour on tape B in the simulator, and is a possible cause of S12-G5 on tape A.

**Faster sending** waits on `tools/pace_bench.py` (bench session 3, part 1). The server waits for the hasseb's report on every frame, which gives about 6.3 frames a second. 174 of 175 frames sent without a report arrived on 2026-12-22, and many in a row have not been tried. If the test passes, a colour in 5C could take about 0.2 s in place of 0.8 s. If it does not, sending stays as it is.

**Not done until the bench has been used:** the output order, one group command on five outputs, how a colour change and a pastel look in 5C, and the two answers for the client (HW-10, HW-12 to HW-16).

**The pictures of the pages** (`pnpm e2e:visual`, by hand) are from Stage 7, so the test fails at the first page. The pages were looked at in fresh pictures and are as intended, but for one small thing: the kelvin boxes cut off the last digit of 2500. New pictures are to be saved on the owner's machine.

**The reviews** and the tests they asked for made 32 findings, and two checks of the fixes made 22 more. A longer run of the flash limit's properties made five (S12b-P2 to S12b-P6). A fourth check failed the fix for one of them, and with the tracing after it made seven more (S12b-C1 to S12b-C7). A fifth check passed the fixes and made five more (S12b-E1 to S12b-E5). A sixth failed one answer to those, a rescan by itself in Hardware, which is out again (S12b-F1 to S12b-F6). A seventh passed that and made six (S12b-G1 to S12b-G6), and an eighth six more in the fixes for those (S12b-H1 to S12b-H6). The owner's answer on S12b-1 brought four more. The ninth (S12b-J), tenth (S12b-K) and eleventh (S12b-L) each failed a fix of the round before, and so did the twelfth (S12b-M), on a colour that lit tape B again after OFF, the thirteenth (S12b-N), on a level of 0 that showed a waiting colour first and on a refused request that ended a slider's value, the fourteenth (S12b-Q), on a slider's 0 that could go out over a newer look, the fifteenth (S12b-S), on one that could be lost, and the sixteenth (S12b-T), on a slider value that came back as a light was dimmed. The seventeenth (S12b-U) passed, with six small findings. A mutation run in the fifteenth also found eight faults in the flash limit that no test had shown. What each found is fixed, but for those in the list below. They are all in `docs/SECURITY_FINDINGS.md`. A few small ones are accepted, S12b-G1 is part of what the owner gave up in ADR 0028, and 16 are open. The rest are fixed. The open ones:

- S12b-K1, the room half way between the two tapes as they fade into each other is not counted: up to six flashes a second on the simulated bus, four through the hasseb. For the owner, before faster sending.
- S12b-N2, one case of it: in C5 a colour that jumps to the other side as its level fades is one change. With tape A brighter, up to six and a half flashes a second on the simulated bus and four through the hasseb. With no fade it makes six on the simulated bus and none too many through the hasseb. A rarer form needs a fade on tape A at the same time (S12b-U3). For the owner, with S12b-K1.
- S12b-T9, on hardware in C5, scenes with a colour stored in an earlier session count as no change: four flashes a second now and then when two are recalled in turn as fast as the hasseb goes. For the owner, with S12b-K1.
- S12b-P5, flashes missed through the hasseb while one light fades and another steps: up to five and a half a second in the simulator. For the owner. S12b-P6 is a rarer way past three. S12b-P4 with S12b-E1 lasts from a lost frame to the next scan. Both are for the owner too.
- S12b-C6, fast steps up held for about a second straight after "On". Before faster sending.
- S12b-G5, a level taken before CONTINUOUS UP has ended, by hand in the console only.
- S12b-G6, raw commands sent fast to an address where nothing answers can hold the real lights. For the owner.
- S12b-H6, no rescan in Both after a frame that failed.
- S12b-F6, what a light comes back to when OFF cut its fade short. For the bench.
- S12b-Q5, a step ends a scene, a look or "All on" that is still going out. For the owner.
- S12b-Q8, two fingers on two sliders of one tape fill the bus queue, and OFF then waits. Before a touch screen is used, with the bench computer.
- S12b-J7, a fade sent within 0.1 s of a slider's last step takes 0.2 s.
- S12b-A11, a long fade from bright white to a colour refused in C5, which is older than this stage.
- S12b-D10, two laws of colour in 5C that the bench has to show.
- S12b-T12, group scenes in 5C held falsely if the hasseb's reports come later than they did. For the bench.

## Tests known to fail now and then in CI

But for the first three, none of these has shown a fault in the app: each failed once or twice on a CI runner, passed on a rerun with nothing changed, and passes locally.

| Test                                                                                      | What happens                                                                                            | Cause                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | State                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/properties/rate.prop.test.ts`, on hardware                                         | A fourth flash, about once in 100,000 streams. CI runs 25 with a fixed seed, so it should not meet them | S12b-P4 to S12b-P6. These are real gaps in the flash limit, not faults in the test. Seeds: 44 at `4446:26:3:2:1:7:1:0:0:2:1:0:0:0:1:5:5` (P4) and `605:55:0:0:0:0:0:0:0:0:0:0` (P5), 33 at `7907:41:0:5:0` and 55 at `3754:38:0:0:0:0:0:0` (P6). The streams changed with the fix for S12b-1, so these paths may not replay. The new ones met P4 once in 63,000 streams, at seed 202, `960:41:0:0:2:2:15:25`. The limit before S12b-1 fails on that one too. Seeds 611 to 614 and 702 meet P5 in 1,000 runs, in quick crossfades in 5C, and seed 11 meets it at the usual number of runs. The limit before the last fixes fails on the same streams. Seed 402 meets K1 at `955:65:0:0:0:1:3:0:1:0:2:1:1:0:16:0:1:5`. Seed 702 meets K1 on the simulated bus too, as one tape goes off at the end of its fade while the other rises. Both streams pass when K1 is counted | Open, for the owner                                                                                                                                                    |
| `tests/properties/rate.prop.test.ts`, "one colour fading into another in 5C", on hardware | Red every time at CI's seed and 25 runs: `expected 5 to be greater than 12.5`                           | The test asks that the limit refuses something in more than half of its streams, to show that they press on it. At the hasseb's pace few of these streams are fast enough to be held, and 5 of 25 were. No light goes over the limit there, and at 60 runs it passes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Open. The floor or the streams have to change, which is the owner's to allow                                                                                           |
| `tests/harness/checker.ts`, in any long random run                                        | A red flash that is not there, for a colour that is exactly 80% red                                     | The checker works out the share of red with no margin, so a rounding takes the red in and out as the level moves. The flash limit had the same fault, and is mended (S12b-T8). Not met at CI's seed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Open. A margin of one in a thousand million would mend it. It loosens the checker, so it is the owner's to allow                                                       |
| `e2e/mounts.spec.ts`, "adds, edits, mirrors and removes mounts"                           | The harness records `request failed` for the light worker's script (PR 29, once)                        | Read from the code, not reproduced: the app ends the light worker when a set-up changes (`src/ui/visualiser/solver.ts`), and if its script is still loading the browser reports the fetch as failed. The harness counts any failed request as a problem                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Open. Either the test should allow an aborted request for a worker the app has ended, or the app should let the worker load before ending it. Decide which in Stage 12 |
| `e2e/server/modes.spec.ts`, the Visualiser in Both                                        | No light 15 s after a `tc` command on a slow runner (PR 19, once)                                       | Not found. The test now waits for the console's answer first, so a repeat shows the reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Open                                                                                                                                                                   |
| `tests/properties/ceiling.prop.test.ts` and `rate-console.prop.test.ts`                   | Timed out at 2 minutes on a slow runner, with no counterexample (twice)                                 | Runner speed: about 1.7 times slower than usual                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Fixed: the floor of the time limit is 5 minutes                                                                                                                        |

## Next

Limits that come from the bench hardware itself are kept in `docs/HARDWARE_LIMITS.md`, for the review of what to use in the house. Add to it after every bench session.

- **The second bench session of Stage 12 is done (2026-12-23).** Every part of `docs/BENCH_SESSION_2.md` was run. The measurements are in `docs/research/da5-l.md` and `docs/research/hasseb.md`, the limits for the house review in `docs/HARDWARE_LIMITS.md`, and what the session showed to be wrong in the app, the simulator and the tools in `docs/SECURITY_FINDINGS.md` as S12-G1 to G13. Passed: a lost bus on whites, both sides of tape B, Both mode with no divergence, Panic, and all 12 fade measurements. Found: a masked colour load switches tape B's side, a scene keeps a colour only when it is handed over, fades run as the standard says, the drivers dim below 1%, and the units offer 5C. The work that followed is done for G1 to G4, G9, G10 and G11. Still open: why a look written from the Looks page lost its colour (G5), one lost colour hand-over (G6), allowing fades on hardware (G8, after Stage 12 with S12-E8), and storing a tape's real colour range (G13, the owner's decision). `docs/TEST_PLAN.md` part 9 is the short list for the next time the bench is on. The security and DALI reviews of this work found no way past the rate guard. What they did find is S12-H1 to H12 in `docs/SECURITY_FINDINGS.md`: eight fixed, one accepted, and four left open with reasons.
- **Stage 12 is closed and merged** as PR 47 on 2026-12-24, with driver B as C5.
- **Decided by the owner on 2026-12-23:** the simulator takes the drivers' measured values after the second bench session (S12-E10), a stored power-on colour above the ceiling is accepted for this stage and fixed after it (S12-E5), and the Playground's side choice on hardware waits for the stage that relaxes the hardware rules (S12-E8). The `rate` unlock is gone (ADR 0028).
- **Older, still open:** the owner's decision on S9-T1, the hidden-tab check by hand, and the flaky mounts test above.
- **Next is bench session 3** (`docs/BENCH_SESSION_3.md`), run by the owner. It starts with ten minutes that settle whether frames can be sent faster. Then record the measurements, the two answers and any change of the output order, and build the faster sending if it passed.
- **After Stage 12b:** the bench computer stage: a Raspberry Pi on the bench reached over the LAN by HTTPS, with the ENTTEC OCTO behind it. That stage replaces the loopback and SSH parts of ADR 0003 and drops WebHID, each with an ADR.
