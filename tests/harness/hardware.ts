/**
 * A "hardware" transport for engine tests: a second simulator behind a connection the test controls.
 */
import type { VirtualClock } from '../../src/bus/clock.ts';
import { withFloors } from '../../src/bus/timing.ts';
import type { TxFrame } from '../../src/dali/sequences.ts';
import type { Engine } from '../../src/engine/engine.ts';
import type {
  HardwareInfo,
  HardwareTransport,
  TransportState,
} from '../../src/engine/transport.ts';
import type { SendResult } from '../../src/safety/types.ts';
import type { Simulator } from '../../src/sim/simulator.ts';
import { SimTransport } from '../../src/transport/sim.ts';

/** A simulator behind a transport whose connection the test controls. */
export class FakeHardware implements HardwareTransport {
  readonly kind = 'server';
  readonly inner: SimTransport;
  st: TransportState = 'down';
  attached = true;
  failConnect: string | undefined;
  engine: Engine | undefined;
  /** When set, decides whether the answer to a frame is lost on the way back. */
  loses: ((f: TxFrame) => boolean) | undefined;
  constructor(
    readonly sim: Simulator,
    clock: VirtualClock,
    /** The pace of the frames: DALI's own unless given, or the hasseb's. */
    pace: Parameters<typeof withFloors>[0] = {},
  ) {
    this.inner = new SimTransport(sim, clock, withFloors(pace), { keepLog: true });
  }
  state(): TransportState {
    return this.st;
  }
  info(): HardwareInfo {
    return { fwMajor: 2, fwMinor: 4, attached: this.attached };
  }
  connect(): Promise<void> {
    if (this.failConnect !== undefined) return Promise.reject(new Error(this.failConnect));
    this.st = 'ready';
    return Promise.resolve();
  }
  disconnect(): Promise<void> {
    this.st = 'down';
    return Promise.resolve();
  }
  send(f: TxFrame): Promise<SendResult> {
    if (this.st !== 'ready') return Promise.resolve({ kind: 'fault', reason: 'down' });
    const r = this.inner.send(f);
    if (this.loses?.(f) !== true) return r;
    return r.then((x) => (x.kind === 'reply' ? { kind: 'no-reply' } : x));
  }
  sendPanic(f: TxFrame): Promise<SendResult> {
    return this.inner.sendPanic(f);
  }
  /** How many frames have been sent to the gear. */
  frames(): number {
    return this.inner.log.length;
  }
  drop(): void {
    this.st = 'down';
    this.engine?.onTransportState('down', 'The connection to the server closed.');
  }
}
