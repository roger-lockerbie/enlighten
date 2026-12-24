/**
 * E-tape-b: tape B's light type (ADR 0029). One setting changes it between C5 and 5C, it stays one
 * light in the app, the same look, sequence and effect play in both, and a simulated driver in the way
 * of its five addresses stops the change with a reason.
 */
import { expect, test, type Page } from '@playwright/test';
import { consoleLog, enter, goTo, noProblems, openApp, openConsole, typeLine } from './app.ts';

const type = (page: Page, name: 'C5' | '5C') =>
  page.getByTestId('tape-b-type').getByRole('button', { name, exact: true });

/** Change the light type on Devices, and wait until tape B is scanned again. */
async function change(page: Page, name: 'C5' | '5C'): Promise<void> {
  await goTo(page, 'Devices');
  await type(page, name).click();
  await expect(page.getByTestId('tape-b-message')).toHaveText(`Tape B is set to ${name}.`);
  await expect(page.getByTestId('device-1')).toContainText(
    name === '5C' ? '5 plain dimmers, as one light' : 'Colour temperature or RGBWAF channels',
    { timeout: 60_000 },
  );
  await expect(page.getByTestId('verified')).toHaveText('2/2 verified', { timeout: 60_000 });
}

const tape = (page: Page) => page.getByTestId('tape-1').getByTestId('tape-text');

test('5C keeps tape B one light, lights white and colour together, and is kept', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const w = await openApp(page);
  await change(page, '5C');
  await expect(page.getByTestId('device-1')).toContainText('A1 to A5');
  await expect(page.getByTestId('device-2')).toHaveCount(0);
  await expect(page.getByTestId('tape-b-output-4')).toHaveValue('WW');

  await goTo(page, 'Playground');
  await expect(page.getByTestId('panel-1')).toContainText('five plain dimmers at A1 to A5');
  await expect(page.getByTestId('panel-2')).toHaveCount(0);
  await enter(page, 'level-1-right', '140');
  await expect(tape(page)).toContainText('4.4%');
  await page.getByTestId('side-1').getByRole('button', { name: 'Colour and white' }).click();
  const colour = page.getByTestId('colour-1');
  await colour.getByRole('button', { name: 'Raw channels' }).click();
  await colour.getByRole('slider', { name: 'Cool white' }).fill('0');
  await colour.getByRole('slider', { name: 'Warm white' }).fill('100');
  await colour.getByRole('slider', { name: 'Blue' }).fill('254');
  await expect(tape(page)).toContainText('channels 0 0 254 100 0');
  // The panel's own buttons reach all five.
  await page.getByTestId('power-1').click();
  await expect(tape(page)).toContainText('off');
  await page.getByTestId('power-1').click();
  await expect(tape(page)).toContainText('channels 0 0 254 100 0');

  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId('verified')).toHaveText('2/2 verified', { timeout: 60_000 });
  await expect(page.getByTestId('panel-1')).toContainText('In 5C', { timeout: 60_000 });
  await noProblems(w);
});

test('one look, sequence and effect play in both light types', async ({ page }) => {
  test.setTimeout(300_000);
  const w = await openApp(page);
  await goTo(page, 'Settings');
  const pastel = { kind: 'rgbwaf', channels: [0, 0, 200, 120, 0, 255] };
  const file = {
    format: 'enlighten-workspace',
    version: 6,
    looks: [{ name: 'Pastel', arc: 130, colour: pastel }],
    slots: [],
    sequences: [
      {
        name: 'There and back',
        steps: [
          { target: { kind: 'short', n: 1 }, arc: 150, colour: pastel, durationMs: 1000 },
          { target: { kind: 'short', n: 1 }, arc: 110, colour: { kind: 'none' }, durationMs: 1000 },
        ],
      },
    ],
    effects: [{ name: 'Breath', type: 'breathe', params: { depth: 8, period: 8 }, targets: [1] }],
  };
  await page.getByTestId('import').setInputFiles({
    name: 'workspace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file), 'utf8'),
  });
  await page.getByTestId('import-dialog').getByRole('button', { name: 'Import' }).click();
  await expect(page.getByTestId('import-done')).toContainText('Imported.');

  for (const name of ['C5', '5C'] as const) {
    if (name === '5C') await change(page, '5C');
    // C5 shows the nearest colour, and says so. 5C shows the look as it is: blue with warm white. After
    // a recall the light is read from the five levels, so its channels may come back scaled to full.
    const shows = name === 'C5' ? /channels \d+ \d+ 254\b/ : /channels 0 0 [1-9]\d+ [1-9]\d+ 0/;

    await goTo(page, 'Looks');
    await page.getByRole('button', { name: 'Edit Pastel' }).click();
    await expect(page.getByTestId('look-near')).toHaveCount(name === 'C5' ? 1 : 0);
    await page.getByTestId('look-editor').getByRole('button', { name: 'Cancel' }).click();
    await page.getByTestId('slots-driver').selectOption('1');
    await expect(page.getByTestId('slot-0-state')).toContainText(
      name === 'C5' ? 'Empty.' : 'The driver holds nothing here now.',
      { timeout: 60_000 },
    );
    await page.getByTestId('slot-0-look').selectOption('Pastel');
    await page.getByTestId('slot-0-write').click();
    await expect(page.getByTestId('slot-0-state')).toContainText('verified', { timeout: 15_000 });
    await expect(page.getByTestId('slot-0-state')).toContainText(
      name === 'C5'
        ? 'It is the nearest colour this driver can show.'
        : 'Holds arc 130, read back.',
    );
    await expect(page.getByTestId('slot-0-state').getByText('assumed')).toHaveCount(
      name === 'C5' ? 1 : 0,
    );
    await page.getByTestId('slot-0-recall').click();
    await expect(tape(page)).toContainText(shows);

    await goTo(page, 'Sequences');
    await page.getByRole('button', { name: 'Open There and back' }).click();
    if (name === 'C5')
      await expect(page.getByTestId('plan-notes')).toContainText('it shows the nearest colour');
    else await expect(page.getByTestId('plan-notes')).toHaveCount(0);
    await page.getByTestId('run-start').click();
    await expect(page.getByTestId('run-ended')).toContainText('Finished', { timeout: 60_000 });
    await expect(page.getByTestId('run-ended')).toContainText('Every change was sent.');
    await expect(tape(page)).toContainText(shows);

    await goTo(page, 'Effects');
    await page.getByRole('button', { name: 'Open Breath' }).click();
    await expect(page.getByTestId('cost-1')).toContainText('frames a second');
    await page.getByTestId('run-start').click();
    await expect(page.getByTestId('run-status')).toContainText('pass 2', { timeout: 60_000 });
    await page.getByTestId('run-stop').click();
    await expect(page.getByTestId('run-ended')).toContainText('Stopped by a person.');
  }
  await noProblems(w);
});

test('the keyboard keeps its place on the output menus, and a slot in another colour says so', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const w = await openApp(page);
  await change(page, '5C');
  const first = page.getByTestId('tape-b-output-1');
  await first.focus();
  await first.selectOption('G');
  await expect(page.getByTestId('tape-b-message')).toContainText('Kept.');
  await expect(first).toHaveValue('G');
  await expect(page.getByTestId('tape-b-output-2')).toHaveValue('R');
  await expect(first).toBeFocused();
  await expect(page.getByTestId('verified')).toHaveText('2/2 verified', { timeout: 60_000 });

  // A look in white, then the same level stored from the console with red lit.
  await goTo(page, 'Looks');
  await page.getByTestId('look-new').click();
  await page.getByTestId('look-name').fill('Whites');
  await enter(page, 'look-level-right', '120');
  await page.getByTestId('look-kind').getByRole('button', { name: 'Colour temperature' }).click();
  await enter(page, 'look-tc-left', '2700');
  await page.getByTestId('look-save').click();
  await page.getByTestId('slots-driver').selectOption('1');
  await page.getByTestId('slot-2-look').selectOption('Whites');
  await page.getByTestId('slot-2-write').click();
  await expect(page.getByTestId('slot-2-state')).toContainText('verified', { timeout: 15_000 });
  await openConsole(page);
  await typeLine(page, 'rgb 1 254 0 0');
  await expect(consoleLog(page)).toContainText('A1 channels 254 0 0');
  await typeLine(page, 'scene 1 store 2 120');
  await expect(consoleLog(page)).toContainText('A5 scene 2 holds 0', { timeout: 15_000 });
  await expect(page.getByTestId('slot-2-state')).toContainText(
    "The driver holds arc 120 in another colour than this look's.",
    { timeout: 15_000 },
  );
  await noProblems(w);
});

test('a panel opened while a driver is read again does not take channels it lacks (S12b-R11)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const w = await openApp(page);
  await goTo(page, 'Playground');
  await page.getByTestId('send-mode').getByRole('button', { name: 'Commit' }).click();
  const panel = page.getByTestId('panel-1');
  const colour = page.getByTestId('colour-1');
  await page.getByTestId('side-1').getByRole('button', { name: 'Colours' }).click();
  await colour.getByRole('button', { name: 'Raw channels' }).click();
  await colour.getByRole('slider', { name: 'Red' }).fill('254');
  await colour.getByRole('slider', { name: 'Green' }).fill('0');
  await colour.getByRole('slider', { name: 'Blue' }).fill('0');
  await enter(page, 'level-1-right', '140');
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(tape(page)).toContainText('channels 254 0 0');

  // Adding a driver reads them all again. The panel is opened before that is over.
  await goTo(page, 'Devices');
  await page.getByTestId('extra-add').click();
  await expect(page.getByTestId('extras-message')).toHaveText('Added a driver at address 6.');
  await goTo(page, 'Playground');
  await expect(panel).toBeVisible();
  await expect(page.getByTestId('side-1')).toHaveCount(0);
  await expect(page.getByTestId('side-1')).toBeVisible({ timeout: 60_000 });
  await enter(page, 'level-1-right', '100');
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(tape(page)).toContainText('channels 254 0 0');
  await expect(tape(page)).toContainText('1.5%');
  await noProblems(w);
});

test('a simulated driver at 2 to 5 stops 5C with a reason, and 5C stops one there', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const w = await openApp(page);
  await goTo(page, 'Devices');
  await enter(page, 'extra-address', '3');
  await page.getByTestId('extra-add').click();
  await expect(page.getByTestId('verified')).toHaveText('3/3 verified', { timeout: 60_000 });
  await type(page, '5C').click();
  await expect(page.getByTestId('tape-b-message')).toContainText('a simulated driver is at A3');
  await expect(type(page, 'C5')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('extra-remove-3').click();
  await expect(page.getByTestId('verified')).toHaveText('2/2 verified', { timeout: 60_000 });
  await change(page, '5C');
  await enter(page, 'extra-address', '3');
  await page.getByTestId('extra-add').click();
  await expect(page.getByTestId('extras-message')).toContainText('5C');
  await expect(page.getByTestId('extras')).toHaveCount(0);
  await noProblems(w);
});

test('a workspace file carries the light type, the output order and the PWM note', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const w = await openApp(page);
  await goTo(page, 'Settings');
  const file = {
    format: 'enlighten-workspace',
    version: 6,
    tapeB: { lightType: '5C', order: ['G', 'R', 'B', 'WW', 'CW'] },
    tapeBPwm: 'FA',
  };
  await page.getByTestId('import').setInputFiles({
    name: 'workspace.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file), 'utf8'),
  });
  const changes = page.getByTestId('import-changes');
  await expect(changes).toContainText('Tape B: 5C, in place of C5.');
  await expect(changes).toContainText('addresses 1 to 5 light G, R, B, WW, CW');
  await page.getByTestId('import-dialog').getByRole('button', { name: 'Import' }).click();
  await expect(page.getByTestId('import-done')).toHaveText('Imported.', { timeout: 60_000 });
  await goTo(page, 'Devices');
  await expect(type(page, '5C')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('tape-b-output-1')).toHaveValue('G');
  await expect(page.getByTestId('tape-b-pwm')).toHaveValue('FA');
  await noProblems(w);
});
