import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { eitherWay } from './submit.ts';

const to = (n: number, value: number): Command => ({ id: 'DAPC', address: short(n), value });
type R =
  | { readonly kind: 'done' }
  | { readonly kind: 'dropped' }
  | { readonly kind: 'refused'; readonly retryAt?: number };

/** Send with the answers given, and say what was sent and what came of it. */
async function tried(cmds: readonly Command[], ...answers: R[]) {
  const sent: (readonly Command[])[] = [];
  const result = await eitherWay<R>(cmds, (c) => {
    sent.push(c);
    return Promise.resolve(answers[sent.length - 1] ?? { kind: 'done' });
  });
  return { sent, result };
}

describe('a change sent in either order', () => {
  const set: Command = { id: 'DTR0', value: 4 };
  const swap = [set, to(4, 200), to(5, 0)];
  const other = [set, to(5, 0), to(4, 200)];

  it('goes once when it passes, or when waiting would not help', async () => {
    expect(await tried(swap)).toEqual({ sent: [swap], result: { kind: 'done' } });
    expect(await tried(swap, { kind: 'dropped' })).toMatchObject({ sent: [swap] });
    expect(await tried(swap, { kind: 'refused' })).toMatchObject({ sent: [swap] });
    // One level has no other order.
    const one = [set, to(4, 200)];
    expect(await tried(one, { kind: 'refused', retryAt: 9 })).toMatchObject({ sent: [one] });
  });

  it('goes with the outputs that fall first when it is held, and what comes before stays first', async () => {
    const r = await tried(swap, { kind: 'refused', retryAt: 9 });
    expect(r).toEqual({ sent: [swap, other], result: { kind: 'done' } });
  });

  it('gives the sooner of two times to try again', async () => {
    const held = (retryAt?: number): R => ({
      kind: 'refused',
      ...(retryAt === undefined ? {} : { retryAt }),
    });
    expect((await tried(swap, held(9), held(7))).result).toEqual(held(7));
    expect((await tried(swap, held(7), held(9))).result).toEqual(held(7));
    expect((await tried(swap, held(7), held())).result).toEqual(held(7));
  });
});
