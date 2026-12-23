/**
 * The drivers' 16 scene slots (SPEC R5.2, R5.3): write a look to a slot and read it back, remove it,
 * read all sixteen, and recall by address, group or broadcast. Each step is an ordinary transaction
 * through the scheduler and the governor.
 */
import { addressText, short, type Address } from '../dali/address.ts';
import {
  readCommands,
  recallCommands,
  recallFadeCommands,
  removeCommands,
  storeCommands,
  type Drive,
  type Look,
  type LookColour,
  type Side,
} from '../design/look.ts';
import { fittingFade, levelsFor, settleColour, type Fitting } from '../design/fitting.ts';
import type { Submit } from '../safety/profile.ts';
import type { Source } from '../safety/types.ts';
import type { FadeSetting } from './engine.ts';
import { recallTargets } from './five.ts';
import { answers, send, StepError } from './submit.ts';

const where = (address: number, slot: number) => `A${String(address)} slot ${String(slot)}`;

/**
 * Store a look and check the level the driver reads back. Throws a `StepError` when the store is
 * refused or the read-back differs.
 */
export async function writeSlot(
  submit: Submit,
  source: Source,
  address: number,
  slot: number,
  look: Look,
  drive: Drive,
  both = false,
  channels = 6,
  waits = false,
): Promise<void> {
  const a = short(address);
  const label = `store ${where(address, slot)}`;
  // The store ends by clearing the colour it loaded, and that would stop a colour fade part way. Bit 4
  // of the status is "fade running".
  if (drive !== 'level') {
    const status = (await answers(submit, [{ id: 'QUERY_STATUS', address: a }], source, label)).at(
      -1,
    );
    if (typeof status === 'number' && (status & 0x10) !== 0)
      throw new StepError(`A${String(address)} is fading. Write the look once it has finished.`);
  }
  // Gear with whites and colours is asked which side is lit, so the "no change" left behind is of
  // that side and the next level command does not change sides (Stage 12 DALI review).
  let lit: Side | undefined;
  if (both) {
    // With a colour loaded the driver names that one's side, not the side that is lit.
    if (waits)
      throw new StepError(
        `A${String(address)} may have a colour waiting, so which side is lit is not known. Set its colour again, then write the look.`,
      );
    const st = (
      await answers(submit, [{ id: 'DT8_QUERY_COLOUR_STATUS', address: a }], source, label)
    ).at(-1);
    if (typeof st !== 'number')
      throw new StepError(`${where(address, slot)}: the driver did not say which side is lit.`);
    lit = (st & 0x80) !== 0 ? 'rgbwaf' : 'tc';
  }
  // One transaction: the store, the read-back, and the temporary colour set to "no change" and cleared.
  const back = (
    await answers(submit, storeCommands(a, slot, look, drive, lit, channels), source, label)
  ).at(-1);
  if (back !== look.arc)
    throw new StepError(
      `${where(address, slot)} reads back ${typeof back === 'number' ? String(back) : 'nothing'}, not ${String(look.arc)}.`,
    );
}

/**
 * The five levels a look is on tape B in 5C, or why it cannot be stored. In C5 a stored colour whose
 * channels add up to more than the ceiling is refused, and the same look is refused here.
 */
export function fiveLevels(
  f: Fitting,
  look: Look,
  now: LookColour,
  ceiling: number,
): number[] | string {
  const colour = settleColour(now, look.colour);
  const { levels, lowered } = levelsFor(f.order, { arc: look.arc, colour }, ceiling);
  return lowered
    ? 'At that level the outputs together would pass the ceiling. Store it at a lower level.'
    : levels;
}

/** Store a level in the same slot of each of tape B's outputs, and check what each reads back. */
export async function writeSlotFive(
  submit: Submit,
  source: Source,
  f: Fitting,
  slot: number,
  levels: readonly number[],
): Promise<void> {
  for (const [i, n] of f.outputs.entries()) {
    const level = levels[i] ?? 0;
    const label = `store ${where(n, slot)}`;
    const back = (
      await answers(
        submit,
        [
          { id: 'DTR0', value: level },
          { id: 'SET_SCENE', address: short(n), value: slot },
          { id: 'QUERY_SCENE_LEVEL', address: short(n), value: slot },
        ],
        source,
        label,
      )
    ).at(-1);
    if (back !== level)
      throw new StepError(
        `${where(n, slot)} reads back ${typeof back === 'number' ? String(back) : 'nothing'}, not ${String(level)}.`,
      );
  }
}

/** Recall a slot on tape B's five outputs: one frame to their group, or one to each. */
export async function recallSlotFive(
  submit: Submit,
  source: Source,
  f: Fitting,
  slot: number,
  fade: FadeSetting | undefined,
): Promise<void> {
  const what = `tape B scene ${String(slot)}`;
  if (fade !== undefined) await send(submit, fittingFade(f, fade), source, `fade for ${what}`);
  await send(
    submit,
    recallTargets(f).flatMap((a) => recallCommands(a, slot)),
    source,
    `recall ${what}`,
  );
}

/** Take a driver out of a scene, and check that it reads back as not in it. */
export async function removeSlot(
  submit: Submit,
  source: Source,
  address: number,
  slot: number,
): Promise<void> {
  const label = `remove ${where(address, slot)}`;
  const back = (await answers(submit, removeCommands(short(address), slot), source, label)).at(-1);
  if (back !== 255)
    throw new StepError(`${where(address, slot)} still reads back a level after the remove.`);
}

/** Read a driver's sixteen slots. The governor keeps what it hears. */
export async function readSlots(submit: Submit, source: Source, address: number): Promise<void> {
  await send(submit, readCommands(short(address)), source, `read the slots of A${String(address)}`);
}

/**
 * Recall a slot. A look's own fade is set first, in a transaction of its own.
 */
export async function recallSlot(
  submit: Submit,
  source: Source,
  target: Address,
  slot: number,
  fade: FadeSetting | undefined,
): Promise<void> {
  const what = `${addressText(target)} scene ${String(slot)}`;
  const set = recallFadeCommands(target, fade);
  if (set.length > 0) await send(submit, set, source, `fade for ${what}`);
  await send(submit, recallCommands(target, slot), source, `recall ${what}`);
}
