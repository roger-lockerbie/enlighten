<!--
  Tape B's light type (ADR 0029): the one setting that says whether its driver is one colour light (C5)
  or five plain dimmers driven as one (5C), what the driver was found to be, the button steps when the
  two differ, and a note of its PWM frequency. DALI can set neither, and cannot read the second.
-->
<script lang="ts">
  import type { TapeBState } from '../../engine/tape-b.ts';
  import type { OutputLabel } from '../../sim/profile.ts';
  import { TAPE_B_TYPES, tapeBAddresses, type TapeBSetting } from '../../sim/settings.ts';
  import { PWM_CODES, PWM_KHZ } from '../../store/schema.ts';
  import Segmented from '../components/Segmented.svelte';
  import StatusChip, { type ChipKind } from '../components/StatusChip.svelte';
  import type { AppState } from '../state.svelte.ts';

  let { app }: { app: AppState } = $props();

  const now = $derived(app.prefs.tapeB);
  const found = $derived(app.snap?.tapeB);
  const onHardware = $derived(app.snap !== undefined && app.snap.target !== 'simulator');
  let message = $state('');
  let working = $state(false);

  const CHIP: Record<TapeBState, ChipKind> = {
    unknown: 'pending',
    checking: 'pending',
    matches: 'verified',
    differs: 'mismatch',
    'no-address': 'mismatch',
    absent: 'pending',
    shared: 'mismatch',
    other: 'mismatch',
    unsure: 'pending',
  };
  const NAMES: Partial<Record<OutputLabel, string>> = {
    R: 'red',
    G: 'green',
    B: 'blue',
    WW: 'warm white',
    CW: 'cool white',
  };

  // The controls are not disabled while a change runs: that would take the keyboard off them.
  async function set(next: TapeBSetting, done: string): Promise<void> {
    if (working) return;
    message = '';
    working = true;
    message = (await app.setTapeB(next)) ?? done;
    working = false;
  }

  /** Say what an address lights. The address that had that colour takes this one's. */
  async function light(place: number, menu: HTMLSelectElement): Promise<void> {
    const colour = menu.value;
    const order = [...now.order];
    const from = order.findIndex((o) => o === colour);
    const [a, b] = [order[place], order[from]];
    if (a === undefined || b === undefined || from === place || working) {
      menu.value = now.order[place] ?? '';
      return;
    }
    order[place] = b;
    order[from] = a;
    await set(
      { ...now, order: order as unknown as TapeBSetting['order'] },
      'Kept. Tape B was switched off for it.',
    );
    // A change that was refused leaves the menu on what was chosen.
    menu.value = now.order[place] ?? '';
  }

  async function again(): Promise<void> {
    if (working) return;
    message = '';
    working = true;
    const r = await app.call({ op: 'recheckTapeB' });
    if (!r.ok) message = 'reason' in r ? r.reason : 'Refused.';
    working = false;
  }
</script>

<section class="stack" aria-labelledby="tapeb-h" data-testid="tape-b">
  <h2 id="tapeb-h">Tape B's light type</h2>
  <p class="muted">
    In C5, tape B is one light that shows its whites or its colours. In 5C, its driver is five plain
    dimmers at addresses 1 to 5. The app drives them as one light that can show white and colour
    together. Your looks, sequences and effects play in both. A change switches tape B off first.
  </p>
  <div class="row">
    <Segmented
      label="Tape B's light type"
      options={TAPE_B_TYPES.map((t) => ({ value: t, label: t }))}
      value={now.lightType}
      onchange={(t: TapeBSetting['lightType']) => {
        if (t !== now.lightType) void set({ ...now, lightType: t }, `Tape B is set to ${t}.`);
      }}
      testid="tape-b-type"
    />
    {#if found !== undefined}
      <span class="row" role="status" data-testid="tape-b-state">
        <StatusChip kind={CHIP[found.state]} />
        <span>{found.text}</span>
      </span>
    {/if}
  </div>
  {#if found !== undefined && found.steps.length > 0}
    <ol class="problem" data-testid="tape-b-steps">
      {#each found.steps as s (s)}<li>{s}</li>{/each}
    </ol>
  {/if}
  {#if onHardware}
    <div class="row">
      <button type="button" aria-disabled={working} onclick={() => void again()}>
        Check again
      </button>
    </div>
  {/if}

  {#if now.lightType === '5C'}
    <fieldset class="row" aria-busy={working}>
      <legend>What each address lights</legend>
      {#each tapeBAddresses('5C') as address, place (address)}
        <label class="row">
          A{address}
          <select
            value={now.order[place]}
            data-testid={`tape-b-output-${String(address)}`}
            onchange={(e) => {
              void light(place, e.currentTarget);
            }}
          >
            {#each now.order as o (o)}<option value={o}>{NAMES[o] ?? o}</option>{/each}
          </select>
        </label>
      {/each}
    </fieldset>
    <p class="muted small">
      No manual says which address drives which colour. This is the order printed on the driver, to
      be checked on the bench.
    </p>
  {/if}

  <div class="row">
    <label class="row">
      PWM frequency on the driver's display
      <select
        value={app.prefs.tapeBPwm}
        data-testid="tape-b-pwm"
        onchange={(e) => {
          const v = PWM_CODES.find((c) => c === e.currentTarget.value);
          app.update({ tapeBPwm: v ?? 'unknown' });
        }}
      >
        <option value="unknown">not noted</option>
        {#each PWM_CODES as c (c)}<option value={c}>{c}, {PWM_KHZ[c]} kHz</option>{/each}
      </select>
    </label>
    <span class="muted small">
      A note for you. DALI cannot read or set it, so the app cannot check it.
    </span>
  </div>
  <p role="status" aria-live="polite" data-testid="tape-b-message">{message}</p>
</section>

<style>
  .problem {
    border-left: 4px solid var(--warn);
    padding-left: calc(var(--space-3) + 1.5em);
    margin: 0;
  }
  fieldset {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    flex-wrap: wrap;
  }
</style>
