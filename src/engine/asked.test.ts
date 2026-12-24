/** U-engine: the order changes were asked for in, and what ends one that waits. */
import { describe, expect, it } from 'vitest';
import type { Source } from '../safety/types.ts';
import { Asked, touches, type Change, type Lights, type Part, type Reach } from './asked.ts';

const BOTH: readonly Part[] = ['level', 'colour'];

/** Ask for a change, and give it as it waits. */
function ask(
  a: Asked,
  lights: Lights,
  { sets = BOTH, off = false, source = 'ui' }: Partial<Reach & { source: Source }> = {},
): Change {
  const c = { lights, sets, off };
  return { ...c, source, place: a.note(c, true) };
}
const off = (a: Asked, lights: Lights): Change => ask(a, lights, { sets: ['level'], off: true });

describe('what was asked for since', () => {
  it('is nothing until a later change reaches the same light', () => {
    const a = new Asked();
    const mine = ask(a, [1]);
    expect(a.since(mine)).toBeUndefined();
    ask(a, [0]);
    expect(a.since(mine)).toBeUndefined();
    const next = ask(a, [1]);
    expect(a.since(mine)).toBe('newer');
    expect(a.since(next)).toBeUndefined();
  });

  it('takes a change to all as one to each', () => {
    const a = new Asked();
    const [one, all] = [ask(a, [1]), ask(a, 'all')];
    expect(a.since(one)).toBe('newer');
    expect(a.since(all)).toBeUndefined();
    ask(a, 'all');
    expect(a.since(all)).toBe('newer');
  });

  it('keeps a change to several lights until each has a newer one', () => {
    const a = new Asked();
    const [two, all] = [ask(a, [0, 1]), ask(a, 'all')];
    ask(a, [0]);
    expect(a.since(all)).toBeUndefined();
    const again = ask(a, [0, 1]);
    ask(a, [0]);
    expect(a.since(again)).toBeUndefined();
    expect(a.left(again, [0, 1])).toEqual([1]);
    ask(a, [1]);
    expect(a.since(again)).toBe('newer');
    expect(a.left(again, [0, 1])).toEqual([]);
    // Which lights there are is not known here, so one light and another are never all of them.
    expect(a.since(all)).toBeUndefined();
    expect(a.left(two, [0, 1])).toEqual([]);
  });

  it('leaves out a light that was switched off, and ends when each of them was', () => {
    const a = new Asked();
    const two = ask(a, [0, 1]);
    off(a, [0]);
    expect(a.since(two)).toBeUndefined();
    expect(a.left(two, [0, 1])).toEqual([1]);
    off(a, [1]);
    expect(a.since(two)).toBe('off');
    const three = ask(a, [0, 1]);
    ask(a, [0]);
    off(a, 'all');
    expect(a.since(three)).toBe('off');
  });

  it('ends a change to lights that are not known when any light is switched off', () => {
    const a = new Asked();
    const all = ask(a, 'all');
    off(a, [0]);
    expect(a.since(all)).toBe('off');
  });

  it('takes a colour and a level as two things', () => {
    const a = new Asked();
    const level = ask(a, [1], { sets: ['level'] });
    const colour = ask(a, [1], { sets: ['colour'] });
    expect(a.since(level)).toBeUndefined();
    ask(a, [1], { sets: ['level'] });
    expect(a.since(level)).toBe('newer');
    expect(a.since(colour)).toBeUndefined();
    // A colour is kept for when the light is on.
    off(a, [1]);
    expect(a.since(level)).toBe('off');
    expect(a.since(colour)).toBeUndefined();
    ask(a, [1]);
    expect(a.since(colour)).toBe('newer');
  });

  it('lets nothing take the place of switching off', () => {
    const a = new Asked();
    const dark = off(a, [0, 1]);
    ask(a, [0, 1]);
    off(a, 'all');
    a.stop();
    expect(a.since(dark)).toBeUndefined();
    expect(a.left(dark, [0, 1])).toEqual([0, 1]);
  });

  it('stands again when what came after it was refused', () => {
    const a = new Asked();
    const mine = ask(a, [0, 1]);
    const newer = ask(a, [0, 1]);
    const dark = off(a, [1]);
    expect(a.since(mine)).toBe('off');
    a.undo(dark.place);
    expect(a.since(mine)).toBe('newer');
    a.undo(newer.place);
    expect(a.since(mine)).toBeUndefined();
    expect(a.left(mine, [0, 1])).toEqual([0, 1]);
    // One that was taken back does not hide one that was not.
    const [all, next] = [ask(a, 'all'), ask(a, 'all')];
    a.undo(all.place);
    expect(a.since(mine)).toBe('newer');
    expect(a.since(next)).toBeUndefined();
  });

  it('keeps a change whose answer has come, however many after it are refused', () => {
    const a = new Asked();
    const mine = ask(a, [1]);
    const newer = ask(a, [1]);
    const refused = Array.from({ length: 40 }, () => ask(a, [1]));
    for (const r of refused.slice(0, 20)) a.undo(r.place);
    a.settle(newer.place);
    for (const r of refused.slice(20)) a.undo(r.place);
    expect(a.since(newer)).toBeUndefined();
    expect(a.since(mine)).toBe('newer');
    // One that has had its answer cannot be taken back.
    a.undo(newer.place);
    expect(a.since(mine)).toBe('newer');
    // With no answer to the newer one, the older stands again however many were refused after it.
    const next = ask(a, [1]);
    const many = Array.from({ length: 40 }, () => ask(a, [1]));
    for (const r of many) a.undo(r.place);
    expect(a.since(next)).toBeUndefined();
  });

  it('takes a change that was not said to be open as one that stands', () => {
    const a = new Asked();
    const mine = ask(a, [1]);
    a.undo(a.note({ lights: [1], sets: BOTH, off: true }));
    expect(a.since(mine)).toBe('off');
  });

  it('puts a control’s value out of date only by what sets the same thing, or a stop of everything', () => {
    const a = new Asked();
    const value = ask(a, [1], { sets: ['level'] });
    const colour = ask(a, [1], { sets: ['colour'] });
    // A step, a scene with a level for another light only, and a stop of a run.
    a.note({ lights: [1], sets: ['level'], off: false }, false, 'step');
    a.note({ lights: [0, 1], sets: BOTH, off: false }, false, { level: [0], colour: [0, 1] });
    expect(a.since(value)).toBe('newer');
    a.stop(false);
    expect([a.outdated(value), a.outdated(colour)]).toEqual([false, true]);
    // Something that may yet be refused counts until it is.
    const next = ask(a, 'all', { sets: ['level'] });
    expect(a.outdated(value)).toBe(true);
    a.undo(next.place);
    expect(a.outdated(value)).toBe(false);
    // A level of 0 is no exception.
    const dark = { ...value, off: true };
    expect(a.since(dark)).toBeUndefined();
    ask(a, [1], { sets: ['level'] });
    expect([a.outdated(value), a.outdated(dark)]).toEqual([true, true]);
    const [again, blue] = [ask(a, [1], { sets: ['level'] }), ask(a, [1], { sets: ['colour'] })];
    const gone = a.note({ lights: [1], sets: ['level'], off: true }, true);
    expect([a.outdated(again), a.outdated(blue)]).toEqual([true, false]);
    a.undo(gone);
    expect(a.outdated(again)).toBe(false);
    a.stop();
    expect([a.outdated(again), a.outdated(blue)]).toEqual([true, true]);
  });

  it('puts a control’s value out of date when its light has been taken two steps since', () => {
    const a = new Asked();
    const step = (lights: Lights, sets: readonly Part[] = ['level']): number =>
      a.note({ lights, sets, off: false }, true, 'step');
    const [before, value] = [step([1]), ask(a, [1], { sets: ['level'] })];
    const dark = { ...value, off: true };
    const colour = ask(a, [1], { sets: ['colour'] });
    a.settle(before);
    step([1]);
    step([0]);
    step([0]);
    expect(a.outdated(value)).toBe(false);
    // One for all lights is one for this light, and one that is refused is none.
    const wide = step('all');
    expect([a.outdated(value), a.outdated(dark), a.outdated(colour)]).toEqual([true, false, false]);
    a.undo(wide);
    expect(a.outdated(value)).toBe(false);
    for (const n of [step([1]), step([1])]) a.settle(n);
    expect([a.outdated(value), a.outdated(dark)]).toEqual([true, false]);
    step([1], ['colour']);
    step([1], ['colour']);
    expect(a.outdated(colour)).toBe(true);
    // A control for all lights goes by the steps of all.
    const all = ask(a, 'all', { sets: ['level'] });
    step('all');
    expect(a.outdated(all)).toBe(false);
    step('all');
    expect(a.outdated(all)).toBe(true);
  });

  it('lets the value of a control go on when only a run is stopped', () => {
    const a = new Asked();
    const [look, value] = [ask(a, [1]), { ...ask(a, [1]), control: true }];
    a.stop(false);
    expect(a.since(look)).toBe('stopped');
    expect(a.since(value)).toBeUndefined();
    a.stop();
    expect(a.since(value)).toBe('stopped');
  });

  it('gives everything up at a stop', () => {
    const a = new Asked();
    const [mine, none] = [ask(a, [1]), ask(a, [])];
    a.stop();
    expect(a.since(mine)).toBe('stopped');
    expect(a.since(none)).toBe('stopped');
    // Switched off says more than stopped.
    off(a, [1]);
    expect(a.since(mine)).toBe('off');
    expect(a.since(ask(a, [1]))).toBeUndefined();
  });

  it('ends a line of a script only for a light switched off, or a stop of everything', () => {
    const a = new Asked();
    const line = ask(a, [0, 1], { source: 'script' });
    ask(a, 'all');
    a.stop(false);
    expect(a.since(line)).toBeUndefined();
    off(a, [0]);
    expect(a.left(line, [0, 1])).toEqual([1]);
    a.stop();
    expect(a.since(line)).toBe('stopped');
    off(a, [1]);
    expect(a.since(line)).toBe('off');
  });

  it('has nothing newer for a change that reaches no light', () => {
    const a = new Asked();
    const none = ask(a, []);
    ask(a, 'all');
    expect(a.since(none)).toBeUndefined();
  });
});

it('touches a light by its address, or every light', () => {
  expect(touches('all', 3)).toBe(true);
  expect(touches([1, 3], 3)).toBe(true);
  expect(touches([1], 3)).toBe(false);
});
