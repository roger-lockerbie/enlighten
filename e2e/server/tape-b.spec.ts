/**
 * E-tape-b against the server with its fake hasseb: the app finds that tape B's driver is not in the
 * light type it is set to, leaves it alone and gives the button steps, and drives it as one light once
 * the two agree (ADR 0029).
 */
import { expect, test } from '@playwright/test';
import { watch } from '../harness.ts';
import { connect, goTo } from './connect.ts';
import { startServer, type Server } from './fixture.ts';

let server: Server | undefined;

test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

test('says when the driver and the setting differ, and drives five outputs once they agree', async ({
  page,
}) => {
  test.setTimeout(400_000);
  server = await startServer();
  const s = server;
  const w = await watch(page);
  await page.goto(s.url);
  await connect(page, 'Hardware');
  const state = page.getByTestId('tape-b-state');
  await expect(state).toContainText('Tape B’s driver is in C5, at address 1.');

  // The app is set to 5C while the driver is still in C5.
  await page.getByTestId('tape-b-type').getByRole('button', { name: '5C', exact: true }).click();
  await expect(state).toContainText('The app is set to 5C, and tape B’s driver is in C5.', {
    timeout: 60_000,
  });
  await expect(page.getByTestId('tape-b-steps')).toContainText('hold both buttons');
  await expect(page.getByTestId('tape-b-held')).toContainText('Tape B is left alone');

  // The driver is changed at its buttons. It resets, loses its address and comes on at full.
  s.type('light-type 5C');
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(state).toContainText('has no address', { timeout: 60_000 });
  const from = s.lines.length;
  s.type('address 1');
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(state).toContainText('Tape B’s driver is in 5C, at addresses 1 to 5.', {
    timeout: 120_000,
  });
  await expect(page.getByTestId('tape-b-held')).toHaveCount(0);
  await expect(page.getByTestId('device-1')).toContainText('A1 to A5', { timeout: 120_000 });
  await expect(page.getByTestId('device-1').getByTestId('profile-status')).toHaveText('verified', {
    timeout: 120_000,
  });
  // It was lit at full after the change, so it is switched off before its profile is written.
  const bus = s.bus(from);
  expect(bus.indexOf('general.Off')).toBeGreaterThanOrEqual(0);
  expect(bus.indexOf('general.Off')).toBeLessThan(bus.indexOf('general.SetMaxLevel'));

  await goTo(page, 'Playground');
  await expect(page.getByTestId('panel-1')).toContainText('five plain dimmers at A1 to A5');
  const then = s.lines.length;
  const level = page.getByTestId('level-1-right').locator('input');
  await level.fill('150');
  await level.press('Enter');
  await expect(page.getByTestId('level-1-feedback')).toContainText('Sent level 150.', {
    timeout: 15_000,
  });
  await s.waitFor(() => s.bus(then).includes('general.DAPC'));
  // Plain dimmers take levels only: no colour command goes to them.
  expect(s.bus(then).filter((c) => c.startsWith('colour.'))).toEqual([]);
  expect(await w.problems()).toEqual([]);
});
