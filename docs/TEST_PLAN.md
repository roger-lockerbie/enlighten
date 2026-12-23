# Test plan

What is tested, how, and to what target. Test IDs are the ones `docs/SPEC.md` section 11 refers to. Tests come with the code in each stage, and `pnpm verify` runs everything here except mutation testing, performance and hardware day.

## 1. Targets

| Measure                                                 | Target                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Line coverage on the pure core (the "pure" folders)     | 90% or more, checked in CI                                                    |
| Branch coverage on `src/safety`                         | 95% or more                                                                   |
| Mutation score on `src/safety` and the `src/dali` codec | 85% or more, with every surviving mutant in `src/safety` listed and explained |
| Golden fixtures                                         | One or more for every supported command, 100% byte equal                      |
| e2e                                                     | Zero CSP violations, console errors or cross-origin requests on every page    |
| Frame time                                              | 4 ms of GPU time at 1440 by 900 with six mounts, on the reference laptop      |
| Radiosity solve                                         | 2 s or less per mount at 5,000 patches, on the reference laptop               |
| Bus timing                                              | Never under 29.1 ms a command, 42.1 ms a query, 56.7 ms a send-twice pair     |
| Panic on hardware                                       | OFF written about 180 ms after the stop when idle (S4.3, ADR 0026)            |
| Hidden-tab sequence                                     | A 30-minute plan ends within 2 s of its planned time                          |

The reference laptop is an Apple M1 Pro until the client's machine is known.

## 2. Unit tests (Vitest, Node)

| ID        | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U-headers | The header set and CSP string (exists from Stage 0, updated for ADR 0002)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| U-dali    | Addresses, the command table, encode and decode, reply decoding, device type context                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| U-sim     | One behaviour test per section of `docs/research/dali.md`: curve, limits, fades, scenes, groups, DTRs, send twice, queries, RESET, power-on, system failure, commissioning, DT8. Each profile setting in both positions. A driver in 5C as five gears, its memory bank 0, and the state a change of light type leaves it in                                                                                                                                                                                                                                                                  |
| U-bus     | Settling times, send-twice spacing, reply windows, transactions kept whole, priorities, utilisation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| U-safety  | Every row of the rule table in the spec, the safety profile sequence and its failure cases, panic and the latch. The flash limit (`src/safety/rate/flash.test.ts`): what counts as a turn, a cut fade, strong red, the room, what counts as one change, the sixth turn and the seventh, and gear whose light is not known. On hardware (`src/safety/governor.hardware.test.ts`): gear the scan could not read, lost frames, and the ceiling with a colour the app has and has not set. Tape B's five outputs as one light, to the ceiling and to the flash limit (`src/safety/five.test.ts`) |
| U-engine  | Compiling intents, shared DTR frames, the coalescer, the router in each target, divergence logging, runners, plan building. Tape B in 5C and the check of its light type (`src/engine/engine.tape-b.test.ts`, `engine.tape-b-hw.test.ts`)                                                                                                                                                                                                                                                                                                                                                    |
| U-design  | Looks and the slot map, the planner, the ten effects, tape B's five levels (`src/design/fitting.test.ts`), the presets, the export, and the checks on stored and imported designs                                                                                                                                                                                                                                                                                                                                                                                                            |
| U-console | Help for every DALI command against the command and rule tables (ADR 0023). Key-sequence tests for every binding, the kill ring, undo, search, completion, the command parser                                                                                                                                                                                                                                                                                                                                                                                                                |
| U-script  | The parser: every statement, every limit, every error message with its line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| U-manual  | The manual's Markdown subset; the book's order, links, search and names; and the files in `docs/manual/`: generated pages fresh, links and pictures resolve, console lines and scripts parse, the subset and the writing rules hold, hardware marks match the ledger (ADR 0024)                                                                                                                                                                                                                                                                                                              |
| U-switch  | Every event and timer of the part 301 machine, and each preset's mapping                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| U-store   | Validators, each migration against its fixture, set-aside on failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| U-light   | Form factors against the closed forms for a cube and a 5 by 1.2 by 2.4 m box, row sums and reciprocity, the direct term against the strip formula and its integral against the flux, clipping by openings, the mesh and its cap, the solve (energy balance, black surfaces, reflectance near 1, linearity, mesh convergence), the lightmap, the scene validator, emitter and diffuser models, the frame, the probe, the camera, the cache and the light worker's protocol                                                                                                                    |
| U-colour  | XYZ conversions and the display matrices, the locus search against McCamy and Duv's sign, white balance, gamut mapping at held luminance, exposure and the tone curve, false colour                                                                                                                                                                                                                                                                                                                                                                                                          |
| U-server  | pytest in `server/` (`pnpm test:server`): Host and Origin checks, GET only, the file list, the headers on every response, the token, message lengths, flags mismatch, device type context, the queue limit, the 3 s stop, stop on exit and on each signal, PANIC with a full queue (nothing queued is sent after OFF), the frame on the hasseb finishing before the stop, the single-use URL token, a missing Origin, the hasseb going and coming, with a fake HID device. The bench scripts in `tools/` keep to their lists and limits, `test_bench_5c.py` among them                       |

## 3. Property tests (fast-check)

| ID          | Property                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P-codec     | `decode(encode(c))` is `c` for every command, and `encode(decode(f))` is `f` for every frame that decodes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| P-ceiling   | For any stream of intents, console lines, script steps and raw frames from any mix of sources, with no confirmed raise, the simulator's output never passes the ceiling. Run for both DA5-L light types and both colour presentations                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P-dtr       | For any stream, a command that reads a DTR is sent only when the governor's view of that DTR equals the simulator's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| P-explain   | For any console line, on the simulator, hardware and Both, `explain` sends no frame, takes no time on the clock, and leaves everything the engine reports but console lines, and the DTR view, as it was (ADR 0023)                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| P-unparse   | For any valid command, the line `explain` prints for it parses back to the same command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P-manual    | The manual's parser takes any text without throwing and gives plain data, keeps every word of plain prose, and answers in good time for a page of nothing but marks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| P-rate      | Whatever is sent, by any road, no light and no room makes more than three full flashes in a second (ADR 0028). Streams built to flash as fast as the bus goes, on the simulator, on hardware and through a transport like the hasseb. Any stream, with RESET unlocked, the ceiling lowered, fade settings changed part way, reconnects, and a driver that fades between its whites and colours. Hardware the governor has never seen, on what the scan reads. Measured on the light the simulated drivers put out, not on the limit's counters. And the other half: with no fade running, a change 170 ms or more after the one before is never held, and small moves go at the speed of the bus |
| P-panic     | For any stream and any moment, after panic at most the frame already on the wire completes, then TERMINATE and broadcast OFF are sent, nothing else follows until Resume, and the guard never delays it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P-sched     | For any set of transactions, frames of one transaction are never interleaved with another's, and no gap is shorter than the floor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P-parser    | The script parser never throws, never returns more than the step limit, and every accepted script prints back to an equivalent script                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P-history   | History expansion never throws, and an expansion of a line with no `!` or leading `^` is the line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| P-validator | The workspace validator never throws on any JSON value, never returns an object with a forbidden key, and accepts everything `exportWorkspace` produces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| P-plan      | Any sequence the check accepts runs on the simulator without a refusal, ends within 2 s of its planned end, and the light keeps to S3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| P-effect    | For any effect and any settings in range, the check refuses it or it runs with no refusal. Either way the light keeps to S3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| P-five      | Tape B gives the same light on every terminal in 5C as in C5, for any level with any white or any colour. For any mix, output order and ceiling, the five together stay under the ceiling, to the rounding of a level, and a light that is on has an output on. Levels read back as a light that gives nearly the same levels (ADR 0029, `tests/properties/fitting.prop.test.ts`)                                                                                                                                                                                                                                                                                                                |
| P-light     | Energy balance in a closed box for random sizes, reflectances and emitter positions, within 2%. Superposition: the response to a sum is the sum of responses. A sum of gamut-mapped colours stays in gamut. The scene and response validators never throw                                                                                                                                                                                                                                                                                                                                                                                                                                        |

P-rate's generators include colour-only changes, several changes in one transaction, scenes, raw frames, group, broadcast and unaddressed frames with gear the governor has not seen, group changes, fades cut short, SET MIN LEVEL and SET MAX LEVEL, RESET under the unlock, lost frames, target switches, reconnects, and several sources at once. P-ceiling uses the same generators. `tests/properties/rate-console.prop.test.ts` holds console lines and script steps to the same limit, and `switch.prop.test.ts` a mashed plate.

P-rate-fade, P-rate-slow, P-rate-diff and P-slow-diff tested rules that ADR 0028 removed, and went with them. `docs/SECURITY_FINDINGS.md` and `docs/MUTATION.md` have what they found.

Any change to the flash limit or panic adds or strengthens a property here in the same commit.

The property tests run on the bench in `tests/harness/`: the scheduler, the governor and the simulator on a virtual clock. P-rate checks them with `tests/harness/checker.ts`, which reads the light from the simulated gear at the times the frames reached it and counts the turns. It shares no code with `src/safety/rate`. With the limit loosened to four and a half flashes a second, four of the properties fail within three cases (ADR 0028). `pnpm verify` runs 25 cases of each. Set `PROP_RUNS` to run more: each stage that changes `src/safety` runs 1,000 before it closes. `pnpm coverage`, and so `pnpm verify`, sets `PROP_SEED` to a fixed seed (`tests/harness/seed.ts`), so the coverage figures do not change from run to run. `pnpm test:prop` leaves it unset and takes fresh cases each time. Until Stage 4 brings intents, the console and scripts, P-ceiling's "sources" are transactions and raw frames tagged with each source. A hardware variant of P-rate runs the governor with a separate shadow that knows nothing at connect, across reconnects.

## 4. Golden and differential tests

- **G-frames.** `tools/golden/generate.py` writes JSON fixtures from python-dali for every supported command: frame bytes, send-twice flag and reply type, the DT8 sequences `tools/first_light.py` sends, and commissioning frames. Tests read only the fixtures.
- **G-hasseb.** The 10-byte reports python-dali's driver builds for a sample of commands, without a device. The server's report builder is tested against the same fixtures (`server/tests/test_hasseb.py`). One departure on purpose: a reply length byte of 8 is accepted as well as 1 (ADR 0012).
- **D-fakes.** Where python-dali's fake gear models a behaviour (clamping, scenes, groups, DTRs, addressing, commissioning), the same command streams run through it and through the simulator, and the query replies are compared. The four known differences in `dali.md` section 15 are listed as expected.
- **G-light.** `tools/reference/trace.ts` (`pnpm reference`) is a small path tracer that shares only the scene description with the light core. It writes the direct and indirect illuminance at 124 points of four set-ups (a channel, a skirting slot, a reveal lit upward, and a low reveal with open ends) to `tests/golden/light/reference.json`, with each estimate's standard error. `src/light/reference.test.ts` reads the file: direct light within 1% or the reference's noise, indirect within 10%, and within 25% at the one point that sits on a shadow edge of bounced light (ADR 0017).
- **D-live.** In Hardware and Both, the server refuses a frame whose flags differ from python-dali's decoding. The server's decoding is checked against every command in `tests/golden/frames.json`, and any such refusal in an e2e run against the fake device is a failure.

## 5. Mutation testing

- **M-safety.** Stryker with the Vitest runner on `src/safety` and the codec in `src/dali` (`pnpm mutate`). It is a development dependency added in Stage 3, and runs on demand and before each stage close that touched those folders, not on every push. Surviving mutants in `src/safety` are listed with reasons in `docs/MUTATION.md`.

## 6. Lint tests

- **L-sinks.** Exists from Stage 0: each banned sink is caught.
- **L-boundary.** A test file proves lint catches an import of a transport's send outside `src/engine/router.ts`, a DOM global or timer in a pure folder, `createPolicy` or `new Worker` outside `src/workers`, and an inline style attribute in a component. Stage 3 adds the pure-folder part (`eslint.boundary.js`, `tests/lint/boundary.test.ts`). The rest comes with the router, the workers and the components.

## 7. End-to-end tests (Playwright, Chromium)

Every e2e test uses the harness in `e2e/harness.ts`, so each also fails on a CSP violation, console error or cross-origin request. E-modes and E-server run from `playwright.server.config.ts`, one at a time, each against its own `python -m server --demo` on the server's fixed port. `pnpm e2e` runs the preview tests, then these.

| ID           | Flow                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E-csp        | Exists. Extended to visit every route, load both workers, and check the meta fallback enforces Trusted Types                                                                                                                                                                                                                                                                           |
| E-shell      | Navigation, preferences persist across a reload, unlocks and the latch do not                                                                                                                                                                                                                                                                                                          |
| E-playground | Level, colour temperature, colour, fade, live and commit modes, clamped and refused values shown                                                                                                                                                                                                                                                                                       |
| E-modes      | Simulator, Hardware and Both against the server with a fake HID device: connect, inventory, safety profile, a divergence logged when the fake is made to differ, fallback on disconnect                                                                                                                                                                                                |
| E-server     | A page from another origin, a wrong Host, a missing or wrong token and a second client are each refused. Closing the tab turns the fake bus off                                                                                                                                                                                                                                        |
| E-ceiling    | Lower at once, raise needs confirmation, a script cannot raise, mismatch shown                                                                                                                                                                                                                                                                                                         |
| E-panic      | Button, Escape twice, and `panic`, from every page, with a dialog open, mid-script and mid-sequence. The latch holds until Resume. An unresponsive bus worker is ended. The button is clicked while a confirmation is open                                                                                                                                                             |
| E-console    | Typing sessions: editing, history, expansion with verify, completion, replies, refusals                                                                                                                                                                                                                                                                                                |
| E-manual     | The Manual page: opens from the rail, F1 and `manual`; links, pictures, tables and hardware marks; search; "Put in console" fills the input and sends nothing; panic from the page                                                                                                                                                                                                     |
| E-keys       | A matrix of every binding against what Chromium lets a page cancel, so the legend is true                                                                                                                                                                                                                                                                                              |
| E-script     | Run, pause, Ctrl-C, a refused step, import of a bad script                                                                                                                                                                                                                                                                                                                             |
| E-import     | Workspace export and import, oversized and malformed files refused, a file with a higher ceiling does not raise it                                                                                                                                                                                                                                                                     |
| E-sequence   | Plan preview, run, stop                                                                                                                                                                                                                                                                                                                                                                |
| E-hidden     | A long sequence with the page hidden, timed against the virtual bus                                                                                                                                                                                                                                                                                                                    |
| E-effects    | Each built-in effect starts, shows its bus cost, and stops                                                                                                                                                                                                                                                                                                                             |
| E-visualiser | Mount editor, presets, cameras, exposure, probe values against the pure core                                                                                                                                                                                                                                                                                                           |
| E-ab         | Two set-ups side by side, one exposure                                                                                                                                                                                                                                                                                                                                                 |
| E-switch     | Every event type by mouse, touch and keyboard, and a plate on an unverified address doing nothing                                                                                                                                                                                                                                                                                      |
| E-tape-b     | The light type changed both ways on the simulator: one light at one address, white and colour together, the same look, sequence and effect in each, a simulated driver in the way refused, and a workspace file that carries the setting. Against the server: the driver and the setting differ, the button steps are given, tape B is left alone, and it is driven once the two agree |
| E-a11y       | Keyboard reach of every control, roles and names, reduced motion, and no element that blinks                                                                                                                                                                                                                                                                                           |

From Stage 5 the preview tests are in `e2e/*.spec.ts`, one file per flow. They run in the Simulator target. `e2e/server/playground.spec.ts` runs E-playground and E-ceiling in Hardware and Both against the fake. It includes a mismatch from the fake's `max-level` quirk, and the order of the hold and the MAX LEVEL writes when lowering. `e2e/devices.spec.ts` covers the simulator settings (R1.6). `e2e/bundle.spec.ts` checks that the entry chunk has no lazily loaded code and stays under 250 kB, ready for three.js in Stage 7. Each test needs about 15 s for the start-up scan, because the simulated bus runs at DALI speed. Panic mid-sequence (E-panic) came in Stage 9, in `e2e/sequence.spec.ts`.

Stage 6 adds `e2e/console.spec.ts` (E-console), `e2e/keys.spec.ts` (E-keys, which checks that each bound key is handled and that Escape then Tab leaves) and `e2e/script.spec.ts` (E-script). `e2e/ceiling.spec.ts` adds a script that tries to raise the ceiling, and `e2e/panic.spec.ts` adds panic mid-script from the button and typed in the console. U-console is in `src/console/*.test.ts`, U-script in `src/script/parse.test.ts`, and P-history and P-parser in their `*.prop.test.ts` files. The U-engine tests for `ConsoleExec` and the script runner run on a virtual clock in `src/engine/console.test.ts`, and cover pause, Ctrl-C, panic, the watchdog, a refused step, the wait for the flash limit, and `first-light` on the simulated bench never passing the ceiling. P-ceiling's second part runs random console lines and scripts through the engine.

Stage 7 adds `e2e/visualiser.spec.ts` (E-visualiser, the engine's part): the page solves in the light worker; a console command shows in the mounts' output and in the probe; a screenshot's pixels match the pure core's `shade` at a grid of points, within 6 levels of 255; false colour matches the palette; the view settings and the page persist; a solved scene is reused; a spoiled cache record is replaced; and measuring the frame leaves the picture unchanged and Panic there to press. `e2e/hallway.spec.ts` is V-hallway's first part. `e2e/csp.spec.ts` visits Scripts and the Visualiser and waits for the light worker. `e2e/bundle.spec.ts` holds the entry chunk under 250 kB and three.js to the renderer's chunk. The harness allows one warning from headless Chromium, in its exact form, "GL Driver Message ... GPU stall due to ReadPixels", which its software GL logs when it reads a frame back to show it. Stage 8 adds `e2e/mounts.spec.ts` (E-visualiser, the editor's part): add, edit, mirror and remove mounts; a refused edit gives its reason; presets; a mount on an address with no driver says so, and one whose driver does not feed all its tape's channels says which; the camera by preset, W, A, S and D, the wheel and the number fields; the probe against the pure core after the camera moves; and the set-up and view kept across a reload. `e2e/ab.spec.ts` is E-ab: two pictures with one exposure and one white balance, a change of cover on B alone, both lit by one console command, and Copy A to B. `e2e/import.spec.ts` carries the set-ups and view settings through export and import, and refuses a set-up that fails the light core's check. `e2e/server/modes.spec.ts` checks, in Hardware and in Both, the "prediction" chip, a mount's output following a console command, and the no-driver note.

Stage 9 adds, with ADR 0020:

- U-design in `src/design/*.test.ts`: looks and the slot map, the planner (fade choice, the gap between 160 s and 3 minutes, chaining, colour, off, steps together, waits), each effect and its refusals, the presets, the export and its guard against spreadsheet formulas, and the checks on everything stored or imported.
- U-engine in `src/engine/runner.test.ts` (the run loop on a hand-driven clock: late wake-ups, no bunching, refusals, stops, repeats), `engine.run.test.ts` (check, run, stop, panic, a scan, one run at a time), `engine.scenes.test.ts` (store, read back, recall by address, group and broadcast, remove, and no temporary colour left behind), `engine.extras.test.ts` (simulated drivers) and `drivers.test.ts`.
- P-plan and P-effect in `tests/properties/design.prop.test.ts`. Each case scans a bench, checks a plan and runs it, about 3 s, so the default is 10 cases each. `PROP_RUNS` raises it.
- `e2e/looks.spec.ts` (E-looks), `e2e/sequence.spec.ts` (E-sequence, with panic part way through a run), `e2e/effects.spec.ts` (E-effects, with a simulated driver beyond the bench), `e2e/hidden.spec.ts` (E-hidden), a simulated driver in `e2e/devices.spec.ts`, and a version 4 workspace in `e2e/import.spec.ts`.

Stage 12b adds, with ADR 0029:

- U-design in `src/design/fitting.test.ts`: the five levels for a light and back, a mix held to the ceiling with its hue kept, which outputs are sent and in what order, and the nearest colour in C5. The planner and effect tests cover tape B in 5C, the point half way in a long colour fade, and what a plan costs at the hasseb's pace.
- U-engine in `src/engine/engine.tape-b.test.ts` (one device and one light, Apply, live controls, commands to lights and to outputs, scenes, a change of light type on the simulator, one design in both) and `src/engine/engine.tape-b-hw.test.ts` (each finding of the check, tape B left alone, the driver followed through its buttons both ways, lost replies, and two drivers at one address).
- U-safety in `src/safety/five.test.ts`. The property P-five. P-plan and P-effect start from tape B in either light type.
- U-store: preferences version 5 and workspace version 6 with their migrations, and the refusal of a file that would put a simulated driver in tape B's way.
- U-server: tape B's driver in 5C, its reset and its buttons in `server/tests/test_fake.py`, and `server/tests/test_bench_5c.py` for the bench script. That script goes round the governor, so its tests hold its list of commands, its cap at arc 170, the 2 s between changes, a scene recalled only once its levels are read back, and the tapes off at every end, with the settings put back.
- E-tape-b in `e2e/tape-b.spec.ts` on the simulator, and in `e2e/server/tape-b.spec.ts` against the server's fake, whose terminal takes `light-type 5C` and `address 1` as the driver's buttons.

E-hidden runs a 2-minute sequence, two of its three steps chained, with the page hidden as the app sees it: `visibilityState` reads "hidden" and `visibilitychange` fires. It holds the run to S5.3: it ends within 2 s of its planned time by the worker's clock and by the test's own, with every change sent. `pnpm e2e:hidden` runs the 30-minute sunrise the same way, by hand. Neither proves what a browser does to a hidden tab's timers. Playwright keeps every page focused and turns the browser's background throttling off, and a test cannot undo either.

### The hidden-tab check, by hand

This is the proof of S5.3 in a real browser. Do it once in Chrome and once in Brave at the Stage 9 review, and again on hardware day.

1. Run `pnpm start` and open `http://127.0.0.1:47821/` in the browser.
2. Open Sequences (Alt-8), choose Sunrise, and press Run. The status line says "Running".
3. Open another tab in the same window and leave the app's tab behind it for the full 30 minutes. Do not minimise the window on the first run, and do minimise it on a second run.
4. Come back. The line under the buttons reads "Finished after 30 min, N s after its planned end. Every change was sent. The latest went out M s after its time." If the browser suspended the page, a further sentence gives the time by the wall clock and how long the page was paused.
5. Pass: N and M are both under 2, and there is no sentence about the wall clock. Record the numbers, the browser and its version in the stage report. Time it with a watch as well: the run should end 30 minutes after Run was pressed.

If a browser fails this, S5 is not met in that browser and the design in ADR 0010 has to change: record the numbers and stop.

Stage 9 ran this once in the desktop app's own browser pane with the pane hidden, and it failed there: the pane suspends a hidden page altogether, so the page's clock moved 7.6 minutes in 42 minutes and the run was 7 minutes in (S9-T1 in `docs/SECURITY_FINDINGS.md`). That pane is not one of the client's browsers, but a browser that freezes a background tab would do the same. On hardware the page holds an open WebSocket, which Chrome counts against freezing a tab. Whether that is enough is what this check finds out.

CI runs Chromium only. The client uses Chrome and Brave, so from Stage 5 the app is checked by hand in both at each stage close, with hardware through the server from Stage 4. The simulator is also checked by hand in Firefox and Safari. The results go in the stage report.

## 8. Visual regression

- **V-ui.** Screenshots of each page in the dark theme at 1440 by 900. Run by hand on the reference laptop with `pnpm e2e:visual`, not in CI, because fonts render differently on Linux and one set of baselines cannot serve both (ADR 0013).
- **V-hallway.** Pictures of the hallway against saved ones, in Chromium's software renderer so CI and laptops agree, with a small per-pixel tolerance (1% of pixels, at a colour threshold of 0.06). One set of baselines serves every platform (`snapshotPathTemplate` in `playwright.config.ts`). Stage 7 has four of the default hallway: tape A warm, the same in false colour, tape B a saturated blue, and both at the night exposure. Stage 8 adds one per mount preset (five, down the hall) and one per cover (five, close up on a lit channel, where the dots show or are blended).
- Numeric checks carry the accuracy: probe values from the pure core against fixtures. Screenshots catch regressions in the shader and layout.

## 9. Performance

- **Perf-frame.** `pnpm perf:frame` opens the Visualiser in a headed browser on a real GPU and presses "Measure frame time" five times. Each press draws a six-mount scene, all lit, 60 times at 1440 by 900 to an off-screen target, each frame forced to finish, in runs of at most 40 ms so the page stays live. The test takes the median against 4 ms. Run by hand on the reference laptop at the close of Stages 7 and 8. CI cannot run it, because it draws in software. Stage 7: medians of 3.05 to 3.34 ms on an Apple M1 Pro. This is the steady figure. One frame drawn from an idle GPU takes 5 to 8 ms (ADR 0017).
- **Perf-solve.** `pnpm perf:solve` times the form factors and the solve in Node for six mounts from 1,000 to 5,000 patches, and the whole solve of the default scene. Stage 7: 0.65 s per mount with six mounts (4,348 patches), and 0.73 s for the default scene, on an Apple M1 Pro.
- **Perf-bus.** The scheduler's frames a second on the virtual clock, against the timing floors.

## 10. Hardware day

A checklist, run in order with the bench powered and both tapes unrolled. The app's hardware check flow (Stage 4) runs parts 2 to 4 and records the answers. Each answer goes into `docs/research/hasseb.md` or `docs/research/da5-l.md`, and into the simulator's profile.

### Part 1: the hasseb, before the bench is wired

- [ ] Read the vendor and product IDs. Expect 04CC and 0802.
- [ ] Dump the HID report descriptor. Record the usage page, usage, any report ID, the report lengths and the polling interval.
- [ ] Note whether the device has a serial number string.
- [ ] Start the server and connect. Record the firmware version.
- [ ] Count idle reports for five seconds.
- [ ] If WebHID is still wanted: from a throwaway page on another port, not the app's origin, request the device in Chrome and print `collections`. Record whether reports are listed, then call `forget()`.

### Part 2: read both drivers, before sending any level

Stage 12 note: the app writes its safety profile when it connects, so the app cannot read the drivers as shipped. Run `server/.venv/bin/python -m tools.read_as_shipped` first, with the server stopped. It sends queries only.

- [ ] Device types, including QUERY NEXT DEVICE TYPE if the answer is 255.
- [ ] Colour type features: Tc capable, xy capable, RGBWAF channel count. This settles how C2 and C5 present colour.
- [ ] Assigned colour for channels 0 to 5.
- [ ] Physical minimum, MIN LEVEL, MAX LEVEL.
- [ ] POWER ON LEVEL, SYSTEM FAILURE LEVEL.
- [ ] Fade time and rate, extended fade time, fast fade time and its minimum.
- [ ] Dimming curve, gear features (automatic activation), RGBWAF control.
- [ ] Colour temperature limits, all four.
- [ ] All 16 scene levels and both group bytes.
- [ ] The colour as shipped: QUERY COLOUR VALUE selectors 226 and 233 to 238.
- [ ] With the `expert` unlock, STORE COLOUR TEMPERATURE Tc LIMIT on driver A, then read it back. Whether limits can be stored at all.
- [ ] Version numbers and memory bank 0.

### Part 3: the transport

- [ ] QUERY STATUS to address 0. Record all 10 reply bytes. Settle byte 4 (1 or 8) and that byte 2 echoes the sequence number.
- [ ] A query to an empty address. Record the status and the time taken.
- [ ] Throughput: 100 level commands, then 100 queries, each sent when the last report arrives.
- [ ] A send-twice command with sniffing on. Measure the gap between the two frames. It passes at 13.5 to 14.7 ms.
- [ ] STORE GEAR FEATURES/STATUS and read back, to settle ENABLE DEVICE TYPE with send-twice commands.
- [ ] Unplug the hasseb mid-session. The app shows the fault, and the tapes do what SYSTEM FAILURE LEVEL says.

### Part 4: the safety profile

- [ ] Write the profile to both drivers and read it back.
- [ ] Power-cycle the drivers. They stay off. Film the first second for any flash.
- [ ] Pull the bus supply for a second. The level does not change.
- [ ] Set SYSTEM FAILURE LEVEL to a low level with a 4 s fade time, pull the bus supply for two seconds, and watch: a step or a fade, and what the tape does when the bus returns. Then write the profile again.
- [ ] Store a warm power-on colour, power-cycle, raise the level. Record the colour.
- [ ] Lower MAX LEVEL below the present level. Record whether the output drops by itself.
- [ ] Panic from the app, from Escape and by closing the tab. Time each to dark.
- [ ] Panic while a send-twice frame with a reply is in flight: check the hasseb keeps frames in order when panic stops waiting after 100 ms (`PANIC_WAIT_MS`).
- [ ] Stop the server with Ctrl-C. The tapes go off.

### Part 5: behaviour (`dali.md` section 16)

ADR 0028 removed the rules that refused fades on colour gear, so every item here can be sent from the console. The second bench session measured several with `tools/fade_bench.py`: a 4 s level fade up, down to off and from off, a new level and an OFF part way, and colour fades of 4 s and 16 s (`docs/research/da5-l.md`). Switch a driver off before moving its address: lit colour gear at a new address counts as every channel full, and the ceiling refuses the move.

- [ ] Fade up from off, with a long fade, logging QUERY ACTUAL LEVEL every 100 ms.
- [ ] A new level mid-fade, and DAPC 255 mid-fade.
- [ ] DAPC 0 with a fade time.
- [ ] A colour change with a 4 s fade. Watch, and poll the fade-running bit. Settled for colour temperature and RGB on 2026-12-23. ADR 0028 dropped the rule that refused it from the app.
- [ ] On driver B at a white, with a 4 s fade time, send an RGB colour: whether the change of side is a step or a fade (`colourTypeChange`). Settled on 2026-12-23: a step, both ways.
- [ ] How low the light goes (S12-E10): at arc levels 85, 43 and 1 on each tape, in a dim room, whether the tape is lit at 1 and whether each step looks dimmer. The manual says 1% (level 85) and the drivers report a physical minimum of 1.
- [ ] Masked colours on driver B: with RGB lit, load a Tc of 65535 and send a level. With the whites lit, load RGB all 255 and ACTIVATE, then WAF alone and ACTIVATE. Whether the lit side changes in any of the three.
- [ ] Switch driver B to the 5C light type at the buttons and run `tools/read_as_shipped.py`: whether the unit has it, the addresses it takes, and whether MAX LEVEL and POWER ON LEVEL survive the switch. Switch back to C5 and read again. Settled on 2026-12-23: it has 5C, at five addresses in a row, and every change of type resets the driver.
- [ ] A colour temperature outside the limits.
- [ ] Temporary colour before and after ACTIVATE (selector 208).
- [ ] What SET SCENE stores as colour, with and without a temporary colour.
- [ ] Send twice with a frame to the other driver in between.
- [ ] Twenty UPs at fade rate 15, querying after each.
- [ ] Level 100, SET MIN LEVEL 150, query: does raising MIN lift the level.
- [ ] DAPC 200, SET MAX LEVEL 150, query at once and after 2 s. Repeat during a slow fade upward. Poll in between, to see whether the DA5-L fades that pull, or the lift from SET MIN LEVEL above. The pull with no fade running is at once (2026-12-22). ADR 0028 dropped the rule this was for (S11-13).
- [ ] GO TO LAST ACTIVE LEVEL at a known level, and query.
- [ ] If QUERY MIN FAST FADE TIME shows support, time a fade at a count of 27 (675 or 700 ms).
- [ ] An extended fade of 16 minutes, timed.
- [ ] Fade time 1, timed: it should run 707 ms. ADR 0028 dropped the 0.7 s rule that rested on it (S6-D16-6).
- [ ] With the tapes covered, once: RESET from the app, then re-read everything, including the stored power-on colour and GO TO LAST ACTIVE LEVEL after the OFF.
- [ ] With the tapes covered, `reset 0` from the console on Hardware and on Both: OFF follows within about 0.4 s, the safety profile verifies, and panic in the 0.35 s between RESET and OFF still ends with the tape off (S6-S5).
- Dropped (ADR 0028): the check of fade times before `FADE_BEHAVIOUR_CONFIRMED` is set. The flag and the slow test are gone (S6-S16-5).
- [ ] Walk `docs/manual/hardware-ledger.md`: for each row, correct the pages it names from what the driver did, then run `pnpm manual:gen` and `pnpm manual:shots` (ADR 0024).
- [ ] `explain tc 0 3000K 30%`, then `trace on` and the same line without `explain`: the frames traced are the frames explained, in the same order (ADR 0023). Repeat for `level 0 30% fade 2s` and `rgb 1 200 10 0`.
- [ ] With the tapes covered, once: IDENTIFY DEVICE from a python-dali script, since the app refuses it. Record what the driver does.

### Part 6: light, with a lux meter if one is to hand

- [ ] Step the level from the physical minimum upward at PWM FA and count distinct readings. Repeat at F2.
- [ ] Sweep colour temperature at a fixed level. Constant lux means constant total.
- [ ] One RGBWAF channel: sweep the channel level at arc level 254, then the arc level with the channel at 254.
- [ ] Lux at the wall for each tape at the ceiling and at the minimum, to set the visualiser's placeholders.
- [ ] Light each white channel of driver A (C2) on its own and note which terminals light, to set the C2 terminal order. Do the same for W and A on driver B (C5).

### Part 7: Both mode

- [ ] Run the comparison set: `first-light`, each built-in night preset and each effect for one minute.
- Dropped (ADR 0028): the list of which sequences and effects the holding rules refuse. The rules are gone, and against simulated drivers nothing in the set is refused on the hardware target.
- [ ] Each of the ten effects on the real tapes: whether it looks as calm as in the simulator, and whether its changes come in step at the hasseb's six frames a second (HW-10).
- [ ] Both tapes at once: `level all`, `tc g1`, and a fade on each tape at the same time. Whether they start together, and by how much they differ (HW-11).
- [ ] Write a look with a colour to a slot and recall it with no fade. Does the colour come back with the level? Then send a level alone: does the stored colour stay, or does the colour from before the store come in? This checks the "no change" temporary colour that a store leaves behind (ADR 0020).
- [ ] A sequence that fades to off over 4 minutes: does the light fade through the last fade and then go off, or go dark at its start (`dapcZeroWithFade`, S9-D3)? And a fade from off: does it start at the minimum (`fadeFromOff`)?
- [ ] Sunrise and colour temperature drift: does the colour move with the fade, or jump at the start of each (`colourFade`, S9-D10)?
- [ ] Store a look with no colour in a slot, change the colour, and recall the slot: the colour should not change (S9-D12).
- [ ] On driver B, which RGBWAF channel is which: the effects take 0 to 2 as red, green and blue, 3 as warm white and 4 as cool (S9-D5).
- [ ] Time Panic to off while a check is running and while an effect runs across six simulated drivers in Both, on an idle machine, against S4.3's figures (S9-I2).
- [ ] The hidden-tab check of section 7, with the 30-minute sunrise running on the tapes in Both.
- [ ] If driver A (C2) presents colour as RGBWAF rather than Tc, `first-light` stops at its first `tc 0` step, where `tools/first_light.py` would go on to tape B. Record it, and change the built-in script to match what the drivers report (DALI review S6-D10).
- [ ] Every divergence is either fixed in the DA5-L profile or explained in the log. No special cases for hardware in the code.

### Part 8: read-backs, timings and faults

This part was written to find out what the old rate guard could trust on hardware (ADR 0019), so that each holding rule could be relaxed by its own ADR. On 2026-12-24 the owner had the rules removed in one step (ADR 0028), so nothing waits on it. An item that existed only for those rules is marked "Dropped". An item the bench sessions answered is ticked, and `docs/research/da5-l.md` has the answer. The rest are still worth doing: the flash limit and the ceiling trust the simulator's model of the driver, and each answer makes the model right.

Run it with the tapes at a low level or covered. Every step can be sent from the console, but for the commands the governor always refuses. The app's hardware check has steps for parts 2 to 4 only. `tools/fade_bench.py` has the level fades, the colour fades, the change between whites and colours on driver B, and the fade settings' read-back.

How to read and measure, from `dali-reviewer`'s closing pass:

- QUERY COLOUR VALUE selectors (`dali.md` section 11). Colour in use: Tc 2 and 226, RGBWAF 9 to 14 and 233 to 238, colour type 240. Temporary colour: Tc 194, RGBWAF 201 to 206, type 208. Read the actual and the report values side by side, at rest and mid-fade, to learn which follows the output.
- Read each value with and without QUERY ACTUAL LEVEL first. python-dali sends it to refresh the report values. If they go stale without it, every colour read-back has to send it.
- Keep MASK apart from no reply. The app's `colourValue` returns nothing for both today, and the temporary colour step depends on telling them apart.
- Bus time: a 16-bit read is about five frames, about 200 ms, and a full RGBWAF read about 1.2 s. Reading a colour mid-fade needs a fade of 10 s or more. With the hasseb's pacing one query takes 50 to 70 ms, so the level and the fade bit cannot both be polled every 100 ms: alternate them and time-stamp each answer from its transmission report.
- Finer than a query allows: fade time 1 (707 ms) and the delay from a frame to the light need a light sensor, high-speed video or the hasseb as a sniffer.
- Other status bits to record with each step: QUERY STATUS bit 2 (lamp on) for the moment of a switch-off, bit 3 (limit error), bit 5 (reset state), bit 6 (missing short address), bit 7 (power failure). QUERY COLOUR STATUS (248): bit 1 for Tc out of range, bits 4 to 7 for the active colour type after a Tc ACTIVATE and after an RGBWAF ACTIVATE on C5 (S8b-R2-D2).

Before the day:

- [ ] Build these steps into the hardware check, and give it its read-backs and order: a fade time of 0 restored and read back before the step that lowers MAX LEVEL (S8b-R5-9).
- [ ] Add profile settings, with sourced defaults, for each unknown here that has none: whether the fade-running bit covers a colour fade, a colour ramp at fade time 0, and fades longer than the DALI table (S8b-R3-9, S8b-R4-3, S8b-R4-6), and from Stage 11 a level ramp at fade time 0 and a faded pull from SET MAX LEVEL or SET MIN LEVEL (S11-13). Then "fix it in the profile" has somewhere to go.
- Dropped (ADR 0028): a hardware version of `first-light`. The built-in script runs on hardware as it is (S8b-R5-10).
- Dropped (ADR 0028): a table from each step to the rule it could relax and the evidence that would do.
- [ ] Merge the items parts 5 and 8 share (the 4 s colour fade, DAPC 0 with a fade, the temporary colour around ACTIVATE), and run part 8's read-backs before part 7.

Read-backs: can the app read the driver's state, in place of assuming it?

- [ ] The colour in use: QUERY COLOUR VALUE for Tc and for each RGBWAF channel, after a connect, after an ACTIVATE, mid-fade and at rest. If it reads true, a scan can read the colour and the colour of DT8 gear can be known again (amendment 1, S5-P1, S8b-R2-D1, S8b-R2-D2).
- [ ] The temporary colour: QUERY COLOUR VALUE for the temporary selectors before and after ACTIVATE, after a scene recall and after a level command. Whether ACTIVATE clears it, and whether a level brings a waiting colour in (rule 2 of amendment 1, S8b-R3-4).
- [ ] The level: QUERY ACTUAL LEVEL every 100 ms through a fade, after GO TO LAST ACTIVE LEVEL, and after a scene recall. If it reads true at rest, a level read back can be trusted (S8b-R3-3).
- [x] The fade settings: write each of fade time, fade rate and extended fade time and read it back, 20 times each. Count any write the driver did not take (S8b-R4-1, `hasseb.md` on the send-twice gap). Settled: 20 of 20 for each (2026-12-23).
- [ ] The colour temperature limits, all four, and a colour temperature outside them: where the driver goes (S8b-I2, S8b-R2-M1).
- [ ] A scene's stored colour, if the driver reports it (S8b-1). Until it does, the slot map marks a stored colour "assumed" (ADR 0020).
- [x] That the driver answers QUERY EXTENDED FADE TIME and DT6 QUERY FAST FADE TIME. Settled: both answered on 2026-12-22.
- [ ] Automatic activation: read QUERY GEAR FEATURES/STATUS (247) bit 0, store it cleared, read it back, power-cycle and read again. If it stays off, a level can never bring a waiting colour in, which removes the mechanism behind S5-P1 and the waiting-colour rule. RESET turns it back on.
- [ ] With the tape lit, the colour before and after STORE COLOUR TEMPERATURE Tc LIMIT in part 2 (S8b-R3-11).

Timing: does the driver move when and for as long as the simulator says?

- [ ] Each fade time from 0 to 15, timed from QUERY ACTUAL LEVEL, against the DALI table. Any that runs longer (S8b-R4-6).
- [x] The fade-running bit in QUERY STATUS during a level fade and during a colour fade, polled every 100 ms. Whether it is set for both, and when it clears (S8b-R3-9, S8b-R4-3). Settled: set throughout a level fade and a colour temperature fade (2026-12-23).
- [x] A colour change with the fade time at 0, watched and polled: one moment, or a short ramp (S8b-R4-6). Settled: at once, for colour temperature (2026-12-23).
- Dropped (ADR 0028): A level change with every fade setting at 0, on each tape, watched with the light sensor, since a query takes 50 to 70 ms and cannot see a short ramp: one step, or a ramp. ADR 0022's "one moment" rests on a step. If it ramps, add a profile setting for the ramp and count it (S11-13).
- [x] A colour change with a fade time of 1 s and of 4 s: whether the colour fades over the fade time, and whether each channel moves one way (S8b-R3-1). Settled: a cross-fade over the fade time at 4 s and at 16 s (2026-12-23). 1 s was not tried.
- Dropped (ADR 0028): a faded level at a steady colour on a tape with a red channel (S8b-R4-D1). It was refused because the 10% red line of the old S3.5 counted as legs. Strong red is now counted by what a whole change does, and a level fade at a steady colour is one change.
- [x] DAPC 0 with a fade time: when the tape switches off (S8b-R4-4). Settled: at about 4.3 s of a 4 s fade (2026-12-23).
- Dropped (ADR 0028): the time from the last frame of a command to the first change in QUERY ACTUAL LEVEL, which was for the old rule's grids (S8b-2).
- [ ] OFF during a colour fade, timed: that the light is off at once. During a level fade it is dark at once (2026-12-23).
- [ ] UP, DOWN, CONTINUOUS UP and CONTINUOUS DOWN at two fade rates, and an extended fade for each multiplier, timed.

Faults: what happens when something is lost?

- [ ] Scan with one driver unpowered, then power it: what the app shows. A group or broadcast level then reaches the driver without being counted, which ADR 0028 accepts (S8b-R4-D2). Then the same with a factory-fresh driver that has no short address: QUERY MISSING SHORT ADDRESS and status bit 6.
- [ ] Power-cycle one driver while connected: what the scan reads afterwards, and what a waiting colour does.
- [ ] Under the reset unlock, with the tapes covered: SET SHORT ADDRESS to move one driver, then a rescan (S8b-R3-7).
- [ ] The DA5-L's push-dim input, if wired: that the app sees the change on its next query (S8b-R3-10, S8b-R4-8).
- [ ] 1,000 presence queries and 1,000 level queries to a driver that is there: count the lost replies and framing errors. The scan's three tries have no evidence behind them yet.
- Dropped (ADR 0028): the check that the holding rules still refuse the next change after a divergence in Both (S8b-R3-2, S8b-R4-3).

### Part 9: left over from the second bench session (2026-12-23)

Short, and best run with the server started as `pnpm server --trace`, so every frame is on record.

- [ ] Write a look with a colour temperature to a slot from the Looks page, move the tape to another colour, and recall the slot. If the colour does not come back, the trace shows what the page sent (S12-G5, HW-09). A possible cause was removed on 2026-12-24, so this is now part 2f of `docs/BENCH_SESSION_3.md`. One hand-over in five did not take last time (S12-G6), so once is not enough: repeat it ten times on A0 and count.
- [ ] The same store by hand, with and without a colour load of "no change" after SET SCENE, to see whether that last load is what loses the colour.
- [ ] `scene 0 store 3` from the console with a colour lit, another colour, then `scene 0 recall 3`: the colour comes back, and nothing moves at the store (S12-G4). The same on tape B lit by its colours.
- [ ] Store a scene with a colour, load a colour temperature of 65535 with no ACTIVATE, then GO TO SCENE: whether the scene's colour shows, or the one that was waiting (`waitingColourAtRecall` in the simulator's profile).
- [ ] Load a temporary colour, send SET SCENE, then a level: whether the level brings the colour in tells whether SET SCENE clears the temporary colour (S12-G7).
- [ ] Repeat the store by hand ten times and count the hand-overs that do not take (S12-G6).
- [ ] Stop the server with Ctrl-C and read what the terminal prints: no segmentation fault (S12-G10).
- [ ] Power driver B with the tape lit before the app connects, or change its light type: the tape goes dark when the app reaches 2/2 verified (S12-G11).
- [ ] On tape B lit by its whites, send a WAF load alone and ACTIVATE: nothing changes (S12-H3). Both sessions tried it from the colours only.
- Moved to part 10: tape B in 5C, which address drives which output, and mixing a colour.

### Part 10: tape B in C5 and in 5C (Stage 12b)

Run from `docs/BENCH_SESSION_3.md`, which has the steps in order, what to look for and what to send back. The app covers most of it. `tools/bench_5c.py` covers what the app cannot show side by side, and `tools/pace_bench.py` the pace of the hasseb. Both go round the app, with the server stopped. The answers go into `docs/research/da5-l.md`, and what they mean for the house into `docs/HARDWARE_LIMITS.md`.

- [ ] Which address drives which output in 5C, one address at a time. If the order is not red, green, blue, warm white, cool white, set it on Devices, and correct the default in the simulator's profile (`outputs5C`).
- [ ] A change of light type each way, C5 to 5C and back, by the app's own steps: whether they match what the buttons and the display do, whether Check again finds the driver, whether the tape goes off by itself, and how long it takes to reach 2/2 verified. After the change back to C5, nothing is left at addresses 2 to 5.
- [ ] While the driver and the setting differ, tape B takes nothing but OFF.
- [ ] One colour to another and back in 5C, as five levels and as one scene recalled by the group, each with no fade and with a 2 s fade. Whether the five levels show as a ripple, and whether the group and its scene work on five outputs at all.
- [ ] Red to blue over 8 s in 5C, straight and by way of the point half way: whether the light dips, and whether the join shows.
- [ ] The pastels in 5C, with white and colour lit together, against the nearest colours in C5, with photographs at one exposure.
- [ ] One white (4000 K at 10%) and one colour at half level (channels 127 0 127) in each light type, photographed at one exposure. The app assumes that a channel's level is its share of the light, and that a white in C5 is split between the warm and the cool output by mirek. If the two types do not match, correct `src/design/fitting.ts`.
- [ ] The ten effects and the colour sequences in each light type: how smooth each is, whether it keeps up, and whether the colour drifts on the way.
- [ ] The level slider and the colour field on the Playground in each light type: whether the tape follows, lags or steps.
- [ ] PWM at 2 kHz (F2) and at 16 kHz (FA) in each light type: slow fades, pastels, the lowest levels, and shimmer on a phone camera.
- [ ] Faster sending: `tools/pace_bench.py`, for how many frames a second the hasseb carries when none waits for a report, and how many are lost.

What follows from the answers:

- [ ] Every answer that differs from the simulator's profile is fixed in the profile, with the source, and the simulator's tests are run again.
- Dropped (ADR 0028): an ADR for each read-back that holds. ADR 0028 stands in place of them.
- [ ] Each item in `docs/SECURITY_FINDINGS.md` that is open "for hardware day" is closed or kept, with what was seen.
- Dropped (ADR 0028): property generators with gear that ignores a frame, loses a reply or misses a scan, as a condition for relaxing a rule. The gap itself is still open as S8b-R4-7.
- Dropped (ADR 0028): a mutation run on the governor's colour rule. The rule is gone. `src/safety/rate/flash.ts` and the governor as it is now have had no run (`docs/MUTATION.md`).
- [x] The ceiling no longer counts DT8 gear on hardware as every channel full once the app has set its colour (ADR 0028). Reading the colour back would let it do so straight after a scan.

Done when the divergence log is clear or explained, the safety profile is verified on both drivers, and every item in part 8 that is not marked "Dropped" has an answer recorded.
