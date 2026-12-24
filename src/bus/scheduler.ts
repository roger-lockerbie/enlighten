/**
 * The scheduler (docs/ARCHITECTURE.md, `src/bus`). It keeps transactions whole, sends their frames one
 * at a time with the researched settling times, asks the governor to judge each transaction just
 * before it starts, and reports every frame back to the governor. Panic drops everything queued and
 * sends TERMINATE and broadcast OFF next, without the governor (SPEC S4).
 */
import { broadcast } from '../dali/address.ts';
import { framesForAll, type TxFrame } from '../dali/sequences.ts';
import type {
  Approved,
  SendResult,
  SentFrame,
  Source,
  Transaction,
  Verdict,
} from '../safety/types.ts';
import type { Cancel, Clock } from './clock.ts';
import {
  DEFAULT_TIMING,
  FORWARD_FRAME_MS,
  planFrames,
  settleMs,
  wireMs,
  withFloors,
  type BusTiming,
} from './timing.ts';

/** Where frames go: the router in Stage 4, a test sink here. */
export interface FrameSink {
  /** Send one frame now. Resolves when the bus is free again. */
  send(frame: TxFrame, approval: Approved): Promise<SendResult>;
  /** Panic's frames. The one route that needs no approval (SPEC S2.1). */
  sendPanic(frame: TxFrame): Promise<SendResult>;
}

/** The parts of the governor the scheduler uses. */
export interface Gate {
  judge(tx: Transaction, now: number): Verdict;
  observe(sent: SentFrame, result: SendResult): void;
  latch(): void;
}

/** `urgent` goes to the head of the queue (the OFF after an unlocked RESET). */
export type Priority = 'urgent' | 'interactive' | 'background';

export type TxResult =
  | {
      readonly kind: 'done';
      readonly tx: Transaction;
      readonly results: readonly SendResult[];
      readonly note?: string;
    }
  | { readonly kind: 'refused'; readonly reason: string; readonly retryAt?: number }
  | { readonly kind: 'dropped'; readonly reason: string; readonly results: readonly SendResult[] }
  | { readonly kind: 'fault'; readonly reason: string; readonly results: readonly SendResult[] };

/** The longest panic waits for a frame already on the wire: a send-twice pair with its reply window. */
export const PANIC_WAIT_MS = 100;

const CLOSED_REASON = 'The connection was replaced.';

/** Panic's transaction: TERMINATE, then broadcast OFF (SPEC S4.3). */
export const PANIC_FRAMES: readonly TxFrame[] = framesForAll([
  { id: 'TERMINATE' },
  { id: 'OFF', address: broadcast },
]);

interface Queued {
  readonly tx: Transaction;
  readonly resolve: (r: TxResult) => void;
  readonly over: (() => string | undefined) | undefined;
}

/** A record of what went on the bus, for the bus monitor and the tests. */
export interface BusRecord {
  readonly frame: TxFrame;
  readonly source: Source;
  readonly wireStart: number;
  readonly deliverAt: number;
  readonly end: number;
  readonly settle: number;
  readonly result: SendResult;
  /** The number of the transaction the frame belongs to. Panic's frames have none. */
  readonly txId?: number;
}

export interface SchedulerOptions {
  readonly clock: Clock;
  readonly sink: FrameSink;
  readonly gate: Gate;
  readonly timing?: Partial<BusTiming>;
  /**
   * Tell the gate each frame reached the gear when its result came back, not one frame time after
   * it was handed over. For a transport that takes its own time, such as the hasseb: its result is
   * the latest the frame can have gone out, so what the gate holds after a frame is never short
   * (ADR 0026). The simulated bus knows the true time and leaves this off.
   */
  readonly observeAtResult?: boolean;
  /**
   * The pace the gate predicts with (ADR 0026): the next approved frame starts no sooner than this
   * long, and its settling time, after the last one started. A transport that answers sooner than
   * it was measured to cannot bring a later frame of a transaction forward of where it was judged.
   * Panic's frames do not wait for it.
   */
  readonly pace?: Pick<BusTiming, 'frameMinMs' | 'twiceMinMs'>;
  /** Called with each frame once it is done. */
  readonly onFrame?: (r: BusRecord) => void;
  /** Called as each approved frame is handed to the sink, before its result. */
  readonly onStart?: (frame: TxFrame, source: Source) => void;
}

export class Scheduler {
  private readonly clock: Clock;
  private readonly sink: FrameSink;
  private readonly gate: Gate;
  readonly timing: BusTiming;
  private readonly observeAtResult: boolean;
  private readonly pace: Pick<BusTiming, 'frameMinMs' | 'twiceMinMs'>;
  /** The earliest the pace lets the bus count as free for an approved frame. Panic ignores it. */
  private paceUntil = -Infinity;
  private readonly onFrame: ((r: BusRecord) => void) | undefined;
  private readonly onStart: ((frame: TxFrame, source: Source) => void) | undefined;
  private readonly interactive: Queued[] = [];
  private readonly background: Queued[] = [];
  private busy = false;
  private onWay: Transaction | undefined;
  private freeAt = -Infinity;
  private wake: Cancel | undefined;
  private current: { abort: () => void } | undefined;
  private panicking: Promise<void> | undefined;
  /** Transactions started, to tag their frames for the governor. */
  private txCount = 0;
  /** How many times panic has run. */
  private panics = 0;
  /** The frame on the wire, if any. Panic waits for it and nothing else. */
  private inFlight: Promise<unknown> | undefined;
  private readonly busyLog: { from: number; to: number }[] = [];
  /** Set by `close`: the connection was replaced, and nothing more goes out from here. */
  private closed = false;

  constructor(o: SchedulerOptions) {
    this.clock = o.clock;
    this.sink = o.sink;
    this.gate = o.gate;
    this.timing = withFloors(o.timing ?? DEFAULT_TIMING);
    this.observeAtResult = o.observeAtResult === true;
    this.pace = o.pace ?? {};
    this.onFrame = o.onFrame;
    this.onStart = o.onStart;
  }

  get queued(): number {
    return this.interactive.length + this.background.length;
  }

  /** The transaction on its way, if any. It is not in the queue then. */
  get sending(): Transaction | undefined {
    return this.onWay;
  }

  /**
   * Queue a transaction. It is judged when it reaches the head of the queue. `over` is asked then too: it
   * says why the transaction is no longer wanted, so that what is behind it does not wait for it.
   */
  submit(
    tx: Transaction,
    priority: Priority = 'interactive',
    over?: () => string | undefined,
  ): Promise<TxResult> {
    if (this.closed)
      return Promise.resolve({ kind: 'dropped', reason: CLOSED_REASON, results: [] });
    return new Promise((resolve) => {
      const q = { tx, resolve, over };
      if (priority === 'urgent') this.interactive.unshift(q);
      else (priority === 'interactive' ? this.interactive : this.background).push(q);
      this.pump();
    });
  }

  /** Share of the last second the bus was busy, settling times included. */
  utilisation(): number {
    const now = this.clock.now();
    const from = now - 1000;
    let busy = 0;
    for (const b of this.busyLog) busy += Math.max(0, Math.min(b.to, now) - Math.max(b.from, from));
    return Math.min(1, busy / 1000);
  }

  private record(from: number, to: number): void {
    this.busyLog.push({ from, to });
    const cutoff = this.clock.now() - 2000;
    while ((this.busyLog[0]?.to ?? Infinity) < cutoff) this.busyLog.shift();
  }

  private pump(): void {
    if (this.busy || this.panicking !== undefined || this.closed) return;
    const next = this.interactive.shift() ?? this.background.shift();
    if (next === undefined) return;
    this.busy = true;
    this.onWay = next.tx;
    void this.run(next).finally(() => {
      this.busy = false;
      this.onWay = undefined;
      this.pump();
    });
  }

  private waitUntil(t: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        this.current = undefined;
        resolve(ok);
      };
      this.current = {
        abort: () => {
          finish(false);
        },
      };
      this.wake = this.clock.at(t, () => {
        finish(true);
      });
    });
  }

  /**
   * Judge a transaction, and its other order when it is refused. With both refused, the sooner one
   * counts. One that no wait would help can still go in its other order, so that is tried as well.
   */
  private judge({ orElse, ...tx }: Transaction, start: number): Verdict {
    const first = this.gate.judge(tx, start);
    if (orElse === undefined || first.kind !== 'refuse') return first;
    const other = this.gate.judge({ ...tx, frames: orElse }, start);
    const when = (v: Verdict): number =>
      v.kind === 'refuse' ? (v.retryAt ?? Infinity) : -Infinity;
    return when(other) < when(first) ? other : first;
  }

  private async run(q: Queued): Promise<void> {
    const over = q.over?.();
    if (over !== undefined) {
      q.resolve({ kind: 'dropped', reason: over, results: [] });
      return;
    }
    const start = Math.max(this.clock.now(), this.freeAt);
    const verdict = this.judge(q.tx, start);
    if (verdict.kind === 'refuse') {
      q.resolve({
        kind: 'refused',
        reason: verdict.reason,
        ...(verdict.retryAt === undefined ? {} : { retryAt: verdict.retryAt }),
      });
      return;
    }
    // Send exactly what was approved: the governor's frozen copy (security review M1).
    const tx = verdict.approval.tx;
    // A panic during this transaction drops the rest of it, however its timers fall (review L1).
    const epoch = this.panics;
    const txId = ++this.txCount;
    const times = planFrames(tx.frames, start, this.timing);
    const results: SendResult[] = [];
    for (let k = 0; k < tx.frames.length; k++) {
      const f = tx.frames[k];
      const at = times[k];
      if (f === undefined || at === undefined) break;
      // Never closer than the settle time to the end of the frame before, whatever the transport took.
      const go = await this.waitUntil(
        Math.max(
          at.wireStart,
          Math.max(this.freeAt, this.paceUntil) + settleMs(f, k === 0, this.timing),
        ),
      );
      if (!go || this.panics !== epoch || this.closed) {
        const reason = this.closed ? CLOSED_REASON : 'Panic dropped this transaction.';
        q.resolve({ kind: 'dropped', reason, results });
        return;
      }
      const wireStart = this.clock.now();
      this.paceUntil =
        wireStart + ((f.sendTwice ? this.pace.twiceMinMs : this.pace.frameMinMs) ?? 0);
      const sending = this.sink.send(f, verdict.approval);
      this.onStart?.(f, tx.source);
      this.inFlight = sending;
      const result = await sending;
      this.inFlight = undefined;
      const end = Math.max(this.clock.now(), wireStart + wireMs(f, this.timing));
      const settle = settleMs(f, k === 0, this.timing);
      this.freeAt = end;
      this.record(wireStart - settle, end);
      const deliverAt = this.deliveredAt(wireStart);
      this.gate.observe(
        { frame: f, at: deliverAt, ...this.earliest(wireStart), source: tx.source, tx: txId },
        result,
      );
      this.onFrame?.({
        frame: f,
        source: tx.source,
        wireStart,
        deliverAt,
        end,
        settle,
        result,
        txId,
      });
      results.push(result);
      if (result.kind === 'fault' || result.kind === 'refused') {
        q.resolve({ kind: 'fault', reason: result.reason, results });
        return;
      }
    }
    q.resolve({
      kind: 'done',
      tx,
      results,
      ...(verdict.kind === 'clamp' ? { note: verdict.note } : {}),
    });
  }

  /**
   * Close the scheduler when its connection is replaced (ADR 0012): drop everything queued, stop the
   * transaction in progress at its next frame, and refuse new work. The frame on the wire finishes.
   * Panic is not sent from here: the connection that replaces this one has its own.
   */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.panics++;
    this.wake?.();
    this.current?.abort();
    for (const q of [...this.interactive.splice(0), ...this.background.splice(0)]) {
      q.resolve({ kind: 'dropped', reason: CLOSED_REASON, results: [] });
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /**
   * Panic: latch the governor, drop the queue, let the frame on the wire finish, then send TERMINATE
   * and broadcast OFF. The flash limit is not asked (SPEC S4.3, S3.8).
   */
  panic(): Promise<void> {
    this.panics++;
    this.gate.latch();
    this.wake?.();
    this.current?.abort();
    for (const q of [...this.interactive.splice(0), ...this.background.splice(0)]) {
      q.resolve({ kind: 'dropped', reason: 'Panic dropped this transaction.', results: [] });
    }
    // A second panic while the first is being sent drops what was queued since, and OFF is on its way.
    if (this.panicking !== undefined) return this.panicking;
    this.panicking = this.sendPanic().finally(() => {
      this.panicking = undefined;
      this.pump();
    });
    return this.panicking;
  }

  private async sendPanic(): Promise<void> {
    // Let a frame already on the wire finish (the sink resolves when the bus is free), but do not wait
    // on a transport that has stopped answering (review L1).
    const inFlight = this.inFlight;
    if (inFlight !== undefined) {
      await Promise.race([
        inFlight.catch(() => undefined),
        this.waitFor(this.clock.now() + PANIC_WAIT_MS),
      ]);
    }
    for (let k = 0; k < PANIC_FRAMES.length; k++) {
      const f = PANIC_FRAMES[k];
      if (f === undefined) continue;
      const settle = settleMs(f, k === 0, this.timing);
      const wireStartAt = Math.max(this.clock.now(), this.freeAt + settle);
      if (wireStartAt > this.clock.now()) await this.waitFor(wireStartAt);
      const wireStart = this.clock.now();
      const result = await this.sink.sendPanic(f);
      const end = Math.max(this.clock.now(), wireStart + wireMs(f, this.timing));
      this.freeAt = end;
      this.record(wireStart - settle, end);
      const deliverAt = this.deliveredAt(wireStart);
      this.gate.observe(
        { frame: f, at: deliverAt, ...this.earliest(wireStart), source: 'panic' },
        result,
      );
      this.onFrame?.({ frame: f, source: 'panic', wireStart, deliverAt, end, settle, result });
    }
  }

  /** When the gate is told a frame reached the gear. Called once the frame's result is in. */
  private deliveredAt(wireStart: number): number {
    const earliest = wireStart + FORWARD_FRAME_MS;
    return this.observeAtResult ? Math.max(earliest, this.clock.now()) : earliest;
  }

  /** With a late time for `at`, the earliest the frame can have reached the gear. */
  private earliest(wireStart: number): { earliest?: number } {
    return this.observeAtResult ? { earliest: wireStart + FORWARD_FRAME_MS } : {};
  }

  private waitFor(t: number): Promise<void> {
    return new Promise((resolve) => {
      this.clock.at(t, resolve);
    });
  }
}
