// Settings states reached by editing and saving (CASES.md sections 1 and 8): field states,
// save refusals, the save conflict, and the upgrade views and pause.
import type { Page } from '@playwright/test';
import { NOW, capture, expect, settle, shoot, test, viewports } from '../harness.js';
import { refusal, switchableConnection } from '../world/session.js';
import { paths, settingsApi, stagingUploads, upgradeStatus, workspaceSettings } from '../world/settings.js';

async function openWorkspace(page: Page) {
  await page.setViewportSize(viewports.desktop);
  await page.goto(paths.workspace);
  await settle(page);
}
/** Drops focus (a focused skip link would show) and returns to the top before a screenshot. */
async function still(page: Page) {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
  });
}
const field = (page: Page, label: string) => page.getByRole('textbox', { name: label });
const save = (page: Page) => page.getByRole('button', { name: 'Save Checkout' });

/** Edits the rows into the four states of the "Field states" board. */
async function editFields(page: Page, timeout: string) {
  await field(page, 'Longest run allowed').fill(timeout);
  await field(page, 'Processes per run').fill('300');
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Output per run' })
    .getByRole('button', { name: 'Inherit instead' })
    .click();
}

test('settings-field-states', async ({ page, api }) => {
  settingsApi(api);
  await openWorkspace(page);
  await editFields(page, '300');
  await expect(page.getByText(/^Must be a whole number from|^Must be from/)).toBeVisible();
  await still(page);
  await capture(page, 'settings-field-states-desktop');
});

test('settings-field-states-couldnt-save', async ({ page, api }) => {
  settingsApi(api).on(
    'patchWorkspaceSettings',
    refusal(422, 'invalid_value', { fields: [{ path: '/patch/runDefaults/budget/timeoutMs', code: 'range' }] }),
  );
  await openWorkspace(page);
  await editFields(page, '100');
  await save(page).click();
  await expect(
    page.getByText('Couldn’t save: Longest run allowed is outside the allowed range. Nothing was changed.'),
  ).toBeVisible();
  await still(page);
  await capture(page, 'settings-field-states-couldnt-save-desktop');
});

test('settings-field-states-saved', async ({ page, api }) => {
  settingsApi(api)
    .on('getWorkspaceSettings', (call) => workspaceSettings({ version: call.index === 0 ? 1 : 2 }))
    .on('patchWorkspaceSettings', workspaceSettings({ version: 2 }));
  await openWorkspace(page);
  await editFields(page, '100');
  await save(page).click();
  await expect(page.getByText(/^Saved\. New runs in Checkout/)).toBeVisible();
  await still(page);
  await capture(page, 'settings-field-states-saved-desktop');
});

test('settings-changed-elsewhere', async ({ page, api }) => {
  settingsApi(api).on('patchWorkspaceSettings', refusal(409, 'conflict'));
  await openWorkspace(page);
  await field(page, 'Longest run allowed').fill('45');
  await save(page).click();
  await expect(page.getByRole('alertdialog', { name: 'Settings changed since you opened them' })).toBeVisible();
  await still(page);
  await capture(page, 'settings-changed-elsewhere-desktop', { viewportOnly: true });
});

test('upgrade-settings-open', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('open'));
  await shoot(page, paths.upgrade, 'upgrade-settings-open');
});

test('upgrade-settings-fenced', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('fenced'));
  await shoot(page, paths.upgrade, 'upgrade-settings-fenced');
});

// Open with unfinished work, before any drain was started.
test('upgrade-settings-draining', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('draining'));
  await shoot(page, paths.upgrade, 'upgrade-settings-draining');
});

test('upgrade-settings-drain', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('drain'));
  await shoot(page, paths.upgrade, 'upgrade-settings-drain');
});

test('upgrade-settings-drained', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('drained'));
  await shoot(page, paths.upgrade, 'upgrade-settings-drained');
});

test('upgrade-settings-activated', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('activated'));
  await shoot(page, paths.upgrade, 'upgrade-settings-activated');
});

test('upgrade-settings-blocked', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('blocked')).on('listInputs', stagingUploads());
  await shoot(page, paths.upgrade, 'upgrade-settings-blocked', {
    ready: async (ready) => {
      await expect(ready.getByRole('region', { name: 'Unfinished uploads in Checkout' })).toBeVisible();
    },
  });
});

/** Opens the blocked drain and asks to discard the first staging upload. */
async function askDiscard(page: Page) {
  await page.setViewportSize(viewports.desktop);
  await page.goto(paths.upgrade);
  await settle(page);
  const uploads = page.getByRole('region', { name: 'Unfinished uploads in Checkout' });
  await uploads.getByRole('button', { name: 'Discard… orders-2026-11.csv' }).click();
  await expect(page.getByRole('dialog', { name: 'Discard this upload' })).toBeVisible();
}

test('upgrade-discard-confirm', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('blocked')).on('listInputs', stagingUploads());
  await askDiscard(page);
  await capture(page, 'upgrade-discard-confirm-desktop', { viewportOnly: true });
});

for (const [name, status, code, text] of [
  ['upgrade-discard-refused', 503, 'upgrade_pending', 'cannot be discarded now'],
  ['upgrade-discard-stale', 409, 'conflict', 'changed since this list was read'],
] as const) {
  test(name, async ({ page, api }) => {
    settingsApi(api)
      .on('getUpgradeStatus', upgradeStatus('blocked'))
      .on('listInputs', stagingUploads())
      .on('deleteInput', refusal(status, code));
    await askDiscard(page);
    await page.getByRole('button', { name: 'Discard upload' }).click();
    await expect(page.getByRole('alert').filter({ hasText: text })).toBeVisible();
    await still(page);
    await capture(page, `${name}-desktop`);
  });
}

test('upgrade-settings-blocked-open', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('blocked-open'));
  await shoot(page, paths.upgrade, 'upgrade-settings-blocked-open');
});

// Upgrading: the tab read the drain, then the backend stopped for the host step.
test('upgrade-offline', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('drained'));
  const connection = await switchableConnection(page);
  await page.setViewportSize(viewports.desktop);
  await page.goto(paths.upgrade);
  await settle(page);
  connection.down = true;
  // The draining page reads again every 5 s; that read finds Beetle stopped.
  await expect(page.getByText('Beetle is offline for the upgrade')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^Lost connection to Beetle/)).toHaveCount(0);
  await still(page);
  await capture(page, 'upgrade-offline-desktop');
  // Ten minutes on, the next check still finds nothing: "Still offline", never a success.
  await page.clock.setFixedTime(new Date(Date.parse(NOW) + 11 * 60_000));
  await expect(page.getByText('Still offline')).toBeVisible({ timeout: 20_000 });
  await still(page);
  await capture(page, 'upgrade-still-offline-desktop');
});

// Upgrading after a reload: the tab saw the drain, Beetle stopped, then the page was reloaded.
test('upgrade-offline-reload', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('drained'));
  const connection = await switchableConnection(page);
  await page.setViewportSize(viewports.desktop);
  await page.goto(paths.upgrade);
  await settle(page);
  connection.down = true;
  await page.route('**/api/v2/auth/session', (route) => route.abort('connectionrefused'));
  await page.reload();
  const title = page.getByRole('heading', { level: 1, name: 'Beetle is offline for the upgrade' });
  await expect(title).toBeVisible();
  await capture(page, 'upgrade-offline-reload-desktop');
});

test('upgrade-still-offline-reload', async ({ page, api }) => {
  settingsApi(api);
  const since = Date.parse(NOW) - 11 * 60_000;
  await page.addInitScript((value) => {
    sessionStorage.setItem(
      'beetle.upgrade.announced',
      JSON.stringify({ operationId: '00000000-0000-4000-8000-0000000000a1', phase: 'fenced', offlineSince: value }),
    );
  }, since);
  await page.route('**/api/v2/auth/session', (route) => route.abort('connectionrefused'));
  await page.setViewportSize(viewports.desktop);
  await page.goto(paths.upgrade);
  await expect(page.getByRole('heading', { level: 1, name: 'Still offline' })).toBeVisible();
  await capture(page, 'upgrade-still-offline-reload-desktop');
});

test('upgrade-paused', async ({ page, api }) => {
  settingsApi(api).on('patchInstallationSettings', refusal(503, 'upgrade_pending'));
  // Tall enough for the whole form, so the sticky save bar rests below the last row
  // instead of over a field (which the target-size scan flags).
  await page.setViewportSize({ ...viewports.desktop, height: 1500 });
  await page.goto(paths.installation);
  await settle(page);
  await field(page, 'Administrator name').fill('Meera K');
  await page.getByRole('button', { name: 'Save installation' }).click();
  await expect(page.getByText('Beetle is paused for an upgrade').first()).toBeVisible();
  await still(page);
  await capture(page, 'upgrade-paused-desktop');
});
