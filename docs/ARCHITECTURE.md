# Architecture

How Enlighten is put together. `docs/SPEC.md` says what it does. The decisions behind this shape are in `docs/adr/`.

## 1. The shape

```
 Page (main thread)                         Bus worker
 ┌───────────────────────────┐   typed    ┌──────────────────────────────────────────┐
 │ UI: playground, console,  │  messages  │ Engine                                   │
 │ visualiser, switches      │ ─────────► │  sources ─► transactions                 │
 │ Stores (mirror of state)  │ ◄───────── │  Scheduler ─► Governor ─► Router         │
 │ Renderer (three.js)       │            │                 │            │           │
 │ IndexedDB, wake lock      │            │           shadow gear     Transports     │
 └───────────────────────────┘            │           (Simulator)    sim │ server    │
              │                           └──────────────────────────────┼───────────┘
              ▼                                                          ▼ WebSocket /bus
 Light worker (radiosity)                              Hardware server (Python) ─► hasseb ─► DALI bus
```

Three rules hold the design together:

1. Every input becomes a transaction, and every transaction passes the governor before a transport sees it.
2. The core is pure TypeScript with no DOM and no direct access to time. It runs the same in Node, in the bus worker and in tests.
3. The simulator always runs. In Simulator mode it is the output. In Hardware and Both it is the governor's shadow and the visualiser's prediction.

## 2. Modules and interfaces

Types are shown in outline. Stage 3 fixes the details.

### `src/dali`: frames and commands

A data-driven command table, encoders and decoders. No state apart from the "previous frame" that device type commands need, which the caller passes in.

```ts
type Frame = { readonly a: number; readonly b: number }; // 16-bit forward frame
type Address =
  | { kind: 'short'; n: number }
  | { kind: 'group'; n: number }
  | { kind: 'broadcast' }
  | { kind: 'unaddressed' };
interface Command {
  id: CommandId;
  address?: Address;
  value?: number;
}
function encode(cmd: Command): {
  frame: Frame;
  sendTwice: boolean;
  reply: ReplyKind;
  deviceType?: number;
};
function decode(frame: Frame, previous?: Frame): Command | undefined;
function decodeReply(cmd: Command, byte: number): Reply;
```

Golden fixtures from python-dali are the oracle for `encode` and `decode`.

### `Clock`

```ts
interface Clock {
  now(): number; // milliseconds, monotonic
  at(time: number, run: () => void): Cancel; // run when now() >= time
}
```

`RealClock` reads `performance.now()` and treats timers as wake-ups only. `VirtualClock` moves when a test tells it to. See ADR 0010.

### `src/sim`: `GearModel` and the simulator

```ts
interface GearModel {
  receive(frame: Frame, at: number): Reply | undefined; // state change and any backward frame
  outputAt(time: number): ChannelDrive; // each channel's drive, 0 to 1, at a time
  snapshot(): GearState; // levels, limits, DTR view, fade, colour
  powerCycle(at: number): void;
  busFailure(at: number): void;
}
```

One implementation, `Da5l`, built from a profile: light type (C1 to C5, or 5C), how it presents colour, and one setting per unknown with its researched default. In 5C a driver is five of them, one for each output, at five addresses in a row, and each unit names its driver and its output. `Simulator` holds a `GearModel` per address, delivers each frame to every model that should hear it, and merges replies (two answers at once become a framing error). `outputAt` is a pure function of state and time, so the preview and the visualiser can sample any moment of a fade.

### `src/safety`: `Governor`

```ts
interface Governor {
  judge(tx: Transaction, state: GovernorState, now: number): Verdict;
  observe(sent: SentFrame, reply: SendResult, state: GovernorState): GovernorState;
}
type Verdict =
  | { kind: 'allow' }
  | { kind: 'clamp'; tx: Transaction; note: string }
  | { kind: 'refuse'; reason: string; retryAt?: number };
```

`GovernorState` holds the ceiling, unlocks, the panic latch, the last frame sent, DTR0 to DTR2, the inventory with its verified flags, and the shadow simulator. `judge` runs the candidate transaction against a copy of the shadow to predict output, applies the rule table in `docs/SPEC.md` section 5 and the flash limit (`rate/flash.ts`, ADR 0028), and returns a verdict. It changes nothing. `observe` is called for each frame once it has been sent, and is the only way state advances. The safety profile builder (S1) and panic (S4) live here too. Two calls serve tape B (ADR 0029): `setFive` says that five addresses are the outputs of one light, for the ceiling and the flash limit, and `holdAddresses` keeps every change but OFF from the addresses it names.

### `src/bus`: `Scheduler`

```ts
interface Scheduler {
  submit(tx: Transaction, source: Source): Promise<TxResult>;
  panic(): Promise<void>;
  utilisation(): number; // share of the last second the bus was busy
}
```

A queue of transactions with two priorities (interactive ahead of background queries). For the transaction at the head it calls `judge`, then sends its frames one at a time through the router with the researched settling times, keeping a send-twice pair, a device type pair and a query pair together. It calls `observe` after each frame. `panic` drops the queue and sends panic's transaction next.

### `Transport`

```ts
interface Transport {
  readonly kind: 'sim' | 'server' | 'webhid';
  state(): 'down' | 'connecting' | 'ready' | 'fault';
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  send(frame: TxFrame): Promise<SendResult>; // the TxFrame carries send-twice and reply flags
  sendPanic(frame: TxFrame): Promise<SendResult>; // TERMINATE, then broadcast OFF
}
type SendResult =
  | { kind: 'sent' }
  | { kind: 'reply'; byte: number }
  | { kind: 'no-reply' }
  | { kind: 'framing-error' }
  | { kind: 'fault'; reason: string }
  | { kind: 'refused'; reason: string };
```

`SimTransport` wraps the simulator and takes as long as the real bus would. `ServerTransport` speaks the protocol in `docs/SPEC.md` section 9 over a socket the worker shell opens, and sends one PANIC message for panic's two frames. `webhid` is reserved (ADR 0003). No transport retries by itself. Only `src/engine/router.ts` calls `send`, and it needs an `Approved` value that only the governor's `judge` creates, used once per frame, in order, in time (ADR 0012). The worker shell constructs transports and passes them to the engine, which gives each connection its own router.

### `Router`

Sends each frame according to the output target:

| Target    | Frame goes to                              | Reply comes from | Shadow                                    |
| --------- | ------------------------------------------ | ---------------- | ----------------------------------------- |
| Simulator | `SimTransport`                             | The simulator    | The simulator is the shadow               |
| Hardware  | `ServerTransport`                          | The hardware     | Fed each frame after the hardware reports |
| Both      | `ServerTransport`, then the same to shadow | The hardware     | As Hardware, and its replies are compared |

The shadow for the hardware is a separate instance from the simulated bench, with its own governor state, reset on every connect and target change (SPEC R1.1a). A frame the server refused or dropped is not given to the shadow. A frame that ended in a fault may have reached the bus, so the state it could have changed becomes unknown (SPEC R1.9). In Both, a difference between the shadow's reply and the hardware's goes to the divergence log, and the hardware's value corrects the shadow where the query makes that possible (levels, limits, fade settings, colour).

### `src/engine`: `Engine`

The one object the page talks to. It owns the scheduler, governor state, router and runners, and exposes:

- `request(intent, source)`: an intent is what a person asked for (set level, set colour, recall a look, raw frame, a console command already parsed). The engine compiles it to transactions. Compiling is where friendly controls are fitted to the ceiling, where ENABLE DEVICE TYPE and DTR loads are added, and where two addresses that take the same colour share their DTR frames.
- Runners for scripts, sequences, effects and switch plates. A runner is a source like any other: it calls `request` and waits.
- The order in which changes were asked for (`asked.ts`), so that one which waits gives way to a newer change to its light, and none lights a tape again after OFF (ADR 0028).
- A live-control coalescer: for a moving slider it keeps the newest value per address and control, and submits it when the previous one has been sent or when a refusal's `retryAt` arrives.
- `subscribe()`: state snapshots and events for the page (device state, verdicts, bus monitor lines, divergence, runner progress).

As built in Stage 9 (ADR 0020):

- `planCheck`, `runDesign` and `stopRun` take a sequence or an effect as its definition, never as frames. The engine plans it again from what the drivers are doing now, so what the page previews and what runs are made by the same pure code.
- `dryrun.ts` checks a plan before it runs: it copies the simulated bench (`Simulator.fork`), gives the copy a governor of its own at the live ceiling, scans it, and runs the plan on a virtual clock. It lets other work in whenever it has held the worker for 12 ms of real time, and a panic ends it, so Panic is not held up by a check. One check runs at a time. The check is on the Simulator target only.
- `runner.ts` is the one run loop, used by the check and by the real run. Each row has an absolute time from the start. A row is sent when the clock reaches its time or as soon after as the clock wakes, and a late row never makes later rows bunch up. A real run waits at most 0.5 s in all for one row the guard holds back, and the check waits for nothing. Any longer refusal stops the run.
- A run is a job of kind `sequence` or `effect`, one at a time. Panic, a target change, a transport fault, the watchdog, a scan and a change of simulator settings stop it. Stopping sends nothing: the lights stay as they are.
- On every target a row is one transaction with its colour, its level and its fade (ADR 0028).
- `scenes.ts` writes, reads, removes and recalls the drivers' scene slots as jobs. `drivers.ts` builds what the planner needs to know about each driver from the snapshot, for the page and the engine alike.
- `setExtras` adds and removes simulated drivers beyond the bench's two. It shares the rebuild of `setBench`: a driver that goes is turned off through the governor first, the addresses being changed take only OFF until they are rebuilt, and the bench is scanned again. Other drivers carry on.
- `protocol.ts` holds the message types and the page's check on what the worker sends. `protocol-in.ts` holds the worker's check on what the page sends, so the page's first chunk does not carry the checks on looks, sequences and effects.

As built in Stage 12b (ADR 0029), tape B in 5C is five addresses on the bus and one light everywhere above the engine:

- **Where the five become one.** `src/design/fitting.ts` turns a level and a colour into five levels and back, orders the frames, and finds the nearest colour for a driver that lights one side at a time. It is pure, and the planner, the engine and the pages share it. `src/engine/five.ts` folds the five outputs' entries in the snapshot into one device and one light, and turns a command meant for the light into commands for its outputs. The engine does the first in the snapshot, and the second in `request`, the live controls and the scene jobs. A `commands` intent says with `light` whether its addresses name lights or bus addresses, so a DALI command typed by name still reaches one output. The scheduler, the governor, the router and the bus monitor see five addresses.
- **What was asked for.** Many lights give the same five levels, so the connection keeps the light last asked for and shows it while the levels still match. Changes to tape B go one after the other, because each is worked out from the one before.
- **The path of the setting.** `TapeB.svelte` calls `setTapeB` in the page's state, which sends the `tapeB` call. `protocol-in.ts` checks it, the worker passes it to `Engine.setTapeB`, and the page keeps it in the preferences once the engine has taken it. The engine tells each connection's governor with `setFive`, builds the simulated driver again through the rebuild that `setBench` and `setExtras` share, and has the hardware looked at again. At start the setting comes from the preferences in the worker's `init` message.
- **The check.** `src/engine/tape-b.ts` asks addresses 1 to 5 what they are (`findTapeB`), and `judgeTapeB` compares the answer with the setting and gives the words, the button steps and whether to hold. The engine runs it as an internal source: first in every hardware scan, and in a job of its own (`align`) for a change of setting and for Check again (`recheckTapeB`). While it runs, and while the two differ, tape B's addresses are held in that connection's governor.
- **The group.** After the safety profile the engine puts the five outputs in group 15 and reads that back. `fiveAlone` in the governor says whether the group holds them and nothing else, and the engine uses the group only then.

### `Store`

```ts
interface Store {
  load<K extends StoreKey>(key: K): Promise<StoreValue<K>>; // validated, migrated, or defaults
  save<K extends StoreKey>(key: K, value: StoreValue<K>): Promise<void>;
  exportWorkspace(): Promise<string>;
  importWorkspace(text: string): Promise<ImportReport>;
}
```

IndexedDB in the page, an in-memory map in tests. See section 5.

### Console core, script parser, switch engine, light core

- `src/console`: the line editor state machine, history and expansion, the command parser, completion. Pure.
- `src/script`: the parser and step list. Pure. The runner is in the engine.
- `src/design`: looks, sequences and effects (ADR 0020). Pure.
  - `look.ts` is a look, the slot map and the commands that store, read, remove and recall a slot. `sequence.ts` is a sequence and its steps. `presets.ts` holds the built-in sequences.
  - `plan.ts` is the planner: steps with start times become rows, each one change to one driver, using the drivers' own fades and chaining them. It also gives every frame with its time, and a plan's cost to the bus: its share, and the longest a change waits. The page gives it the pace of the target in use.
  - `fitting.ts` is tape B's five outputs in 5C as one light (ADR 0029).
  - `effects.ts` holds the ten effects, each a function from its settings and the drivers it is aimed at to timed steps.
  - `export.ts` writes a plan as CSV and JSON. `schema.ts` checks everything stored or taken from outside. `stored.ts` is the stored record and its part of a workspace file.
- `src/switch`: the part 301 event machine per button, on a `Clock`. Pure.
- `src/light`: pure, and shared by the light worker, the page, the probe and the tests (ADR 0017).
  - `scene.ts` is the scene as plain data, with its validator and defaults. `geometry.ts` turns it into faces, openings (portals) and each tape's lit rectangle, and finds the surface under a ray. `camera.ts` is the view as numbers.
  - `polygon.ts` is Lambert's edge integral with clipping by openings. `mesh.ts`, `radiosity.ts` and `atlas.ts` are the patches, the form factors and solve, and the lightmap. `response.ts` is `solveScene`: one lightmap layer per mount.
  - `emitter.ts` and `diffuser.ts` are the tape and cover data, each value with its basis. `frame.ts` turns the simulator's drives into each mount's colour for a frame. `probe.ts` reads the light at a point.
  - `colour/` is XYZ, the locus, white balance, gamut mapping, exposure and false colour.
  - `protocol.ts` and `cache.ts` are the light worker's messages and the checks on a solved response. `limits.ts` holds the sizes both sides share.

## 3. The path every input takes

| Source                                                                 | Enters as                                 | Then                                                                                                                                                                               |
| ---------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Playground control                                                     | An intent from the page                   | Coalescer, compile, scheduler, governor, router                                                                                                                                    |
| Console command                                                        | Parsed command, sent as an intent         | Compile, scheduler, governor, router. The result prints in the console                                                                                                             |
| Raw frame                                                              | `raw` intent with two bytes               | No compile step. Decoded and judged by the governor like any frame                                                                                                                 |
| Script                                                                 | Step list held by the script runner       | Each step is a console command intent                                                                                                                                              |
| Sequence                                                               | Plan held by the sequence runner          | On the simulator, checked by the governor on a copy first. Then one intent per step                                                                                                |
| Effect                                                                 | Generator held by the effect runner       | As a sequence, repeating                                                                                                                                                           |
| Switch                                                                 | Button events into the switch engine      | Mapped actions become intents                                                                                                                                                      |
| Import                                                                 | Validated data into the store             | The import itself sends nothing. A lower ceiling, the simulated drivers and tape B's light type are then set as a person sets them. The rest is used later through the paths above |
| Ceiling control                                                        | A governor setting, then profile writes   | The writes are transactions like any other                                                                                                                                         |
| Tape B's light type                                                    | A setting in the engine and the governor  | The simulated driver is rebuilt, and the hardware is checked by an internal source                                                                                                 |
| Scan, safety profile, tape B's check, background check, hardware check | Internal sources in the engine            | Transactions through the scheduler and governor like any other                                                                                                                     |
| Panic                                                                  | A message handled first by the bus worker | Scheduler `panic()`, straight to the transports                                                                                                                                    |

After the router, every frame that was sent reaches `observe`, the shadow, the bus monitor and, through `outputAt`, the bench preview and the visualiser. The visualiser reads the shadow in every mode. It never reads the hardware.

## 4. The hardware server

`server/` is a Python package of small modules (ADR 0012):

| Module     | Job                                                                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `__main__` | Arguments (the `dist` path and demo options, nothing network-related), the URL token, the terminal, and the stop on each signal                                                   |
| `app`      | The one way the server is built: 127.0.0.1 only, compression off, 64-byte messages                                                                                                |
| `web`      | Host check, GET only, static files from `dist/` with a fixed list of types, the security headers, and the upgrade with its Origin check                                           |
| `session`  | One client, the tokens, the queue of at most 8, the 3 second timer, and the stop                                                                                                  |
| `protocol` | The SPEC section 9 messages                                                                                                                                                       |
| `frames`   | python-dali decoding, with the previous frame as device type context                                                                                                              |
| `hasseb`   | Opens 04CC:0802 through hidapi, builds 10-byte reports, matches sequence numbers, times out, drops idle reports, notices an unplug                                                |
| `fake`     | A fake hasseb and bench, for CI and `--demo`. `--demo-light-type` starts tape B's driver in C5 or 5C, and `light-type` and `address` typed in the terminal do what its buttons do |

python-dali decodes each frame, so the server knows by itself whether to send twice and whether to wait for a reply. The header values come from a JSON file that `config/security.ts` writes at build time, and a test checks the two match. The server refuses to start without it, and sends the headers on every response, worker scripts included, because a worker takes its CSP from its own response.

Remote use: the server runs on the bench computer, and the other computer forwards 127.0.0.1:47821 to it over SSH. Both ends are loopback, so the Host and Origin checks pass unchanged. The server cannot tell a forwarded client from a local one. The app no longer asks whether the person can see the lights: the answer only ruled the `rate` unlock, and ADR 0028 removed both. The README says to keep a way to stop the server within reach of the bench.

## 5. Persistence and migrations

- Stores and their keys are in ADR 0009. Each value is `{ version, data }`.
- `load` reads, checks the version, runs the migrations from that version to the present one, validates the result, and returns it. Failure at any step sets the record aside under a dated key and returns defaults.
- Migrations live in `src/store/migrations/`, one file per step, each with a fixture of the old shape.
- The same validators check workspace files and stored records.
- The radiosity cache is keyed by a hash of geometry, materials and the solver's version, with the hashed text stored beside the layers and compared on read. It is safe to delete, and is validated for shape, size and values like anything else. A record that fails is deleted and solved again. Four scenes are kept. It shares the store's backend through `src/store/light.ts`, which only the Visualiser loads.
- History is written line by line as commands run, so a reload or a closed tab loses nothing.

## 6. Folder layout

```
config/            security headers, shared by Vite and the server
docs/              brief, spec, architecture, threat model, test plan, UI, ADRs, research
e2e/               Playwright tests
server/            the hardware server (Python), its requirements and tests
src/
  dali/            frames, addresses, command table, codec          pure
  sim/             GearModel, Da5l, Simulator                       pure
  bus/             Scheduler, timing                                pure
  safety/          Governor, flash limit, safety profile, panic      pure
  engine/          Engine, router, runners, coalescer, protocol,    pure
                   inventory, divergence, commissioning, hardware check,
                   tape B's light type
  console/         line editor, history, parser, completion         pure
  script/          script parser                                    pure
  design/          looks, slot map, planner, effects, export        pure
  switch/          part 301 event machine, presets                  pure
  light/           radiosity, direct term, emitters, colour,        pure
                   and the bench preview's placeholder colour
  store/           validators, migrations, Store interface          pure (the IndexedDB adapter is src/ui/idb.ts)
  transport/       SimTransport, ServerTransport, wire codec        pure: the worker passes the WebSocket
  workers/         bus worker and light worker shells, the Trusted Types policy
  ui/              Svelte components, stores, design tokens, and the three.js renderer
                   and its shaders in ui/visualiser
tests/             cross-module tests, lint tests, golden fixtures
tools/golden/      fixture generator (python-dali)
tools/reference/   reference path tracer for the light core's fixtures
tools/perf/        solve timing
tools/first_light.py
```

"Pure" means no DOM, no `window`, no timers and no network, enforced by a lint rule on imports and globals for those folders. Coverage targets in `docs/TEST_PLAN.md` apply to them.

## 7. What runs where

| Thread       | Holds                                                                 | Why                                                              |
| ------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Page         | UI, renderer, IndexedDB, wake lock, the session token until handed on | DOM and WebGL live here                                          |
| Bus worker   | Engine and everything under it, the WebSocket                         | Timing free of the UI, and timers that hidden tabs do not slow   |
| Light worker | Radiosity solves                                                      | A solve takes up to a second or two and must not hold up the bus |

The page passes the token to the bus worker in its first message and then drops its own copy.
