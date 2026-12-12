// Settings states reached by editing and saving (CASES.md sections 1 and 8): field states,
// save refusals, the save conflict, and the upgrade views and pause.
import type { Locator, Page } from '@playwright/test';
import { NOW, capture, type Json, expect, freeze, settle, shoot, test, thaw, viewports } from '../harness.js';
import { refusal, switchableConnection } from '../world/session.js';
import {
  hostRecordStatus,
  longDrain,
  paths,
  settingsApi,
  stagingUploads,
  upgradeStatus,
  workspaceSettings,
} from '../world/settings.js';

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
/**
 * The browser's release check (release-notice) as one recorded outcome: GitHub is never
 * reached from a test (a request fails), and the record is fresh, so the shell does not ask.
 * By default the last check found the fixture's release 2.4.0 at 23:15.
 * Without this, the shell would ask GitHub live and the screen would show whatever it said.
 */
const CHECKED = Date.parse(NOW) - 25 * 60_000;
type ReleaseRecord = { checkedAt: number; version: string | null; failed: boolean; succeededAt: number | null };
async function releaseCheck(page: Page, record: ReleaseRecord) {
  // The shell's Update available card follows the bundle's own version, which each release
  // bumps; it is dismissed so these baselines show only the Upgrade screen's check.
  await page.addInitScript(
    ([value, version]) => {
      localStorage.setItem('beetle.updates.latest', value);
      if (version) localStorage.setItem('beetle.updates.dismissed', version);
    },
    [JSON.stringify(record), record.version] as const,
  );
}
test.beforeEach(async ({ page }) => {
  await page.route('https://api.github.com/**', (route) => route.abort('connectionrefused'));
  await releaseCheck(page, { checkedAt: CHECKED, version: '2.4.0', failed: false, succeededAt: CHECKED });
});
/** The reported installation: 2.1.0, open, nothing unfinished. */
const installed210 = (): Json => ({
  ...(upgradeStatus('open') as { [key: string]: Json }),
  release: { name: '2.1.0', metadataSchema: 47 },
});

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

// Check for upgrade: up to date (Prepare a quiet link), a newer release (Prepare primary), and
// GitHub unreachable after a click, with the last successful check.
test('upgrade-check-current', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', installed210());
  await releaseCheck(page, { checkedAt: CHECKED, version: '2.1.0', failed: false, succeededAt: CHECKED });
  await shoot(page, paths.upgrade, 'upgrade-check-current', { viewports: ['desktop', 'phone'] });
});

test('upgrade-check-available', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', installed210());
  await releaseCheck(page, { checkedAt: CHECKED, version: '2.2.0', failed: false, succeededAt: CHECKED });
  await shoot(page, paths.upgrade, 'upgrade-check-available', { viewports: ['desktop', 'phone'] });
});

test('upgrade-check-failed', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', installed210());
  const yesterday = Date.parse(NOW) - 26 * 60 * 60_000;
  await releaseCheck(page, { checkedAt: yesterday, version: '2.1.0', failed: false, succeededAt: yesterday });
  for (const viewport of ['desktop', 'phone'] as const) {
    await page.setViewportSize(viewports[viewport]);
    await page.goto(paths.upgrade);
    await settle(page);
    await page.getByRole('button', { name: 'Check for upgrade' }).click();
    await expect(page.getByText('Couldn’t reach GitHub')).toBeVisible();
    await still(page);
    await capture(page, `upgrade-check-failed-${viewport}`);
  }
});

// Fenced with the host's record of this operation: Awaiting activation.
test('upgrade-settings-fenced', async ({ page, api }) => {
  settingsApi(api).on('getUpgradeStatus', upgradeStatus('fenced'));
  await shoot(page, paths.upgrade, 'upgrade-settings-fenced');
});

for (const outcome of [
  'awaiting',
  'activated',
  'rolled-back',
  'rolled-back-admin',
  'rolled-back-history',
  'recovery',
] as const) {
  test(`upgrade-host-${outcome}`, async ({ page, api }) => {
    settingsApi(api).on('getUpgradeStatus', hostRecordStatus(outcome));
    await shoot(page, paths.upgrade, `upgrade-host-${outcome}`, { viewports: ['desktop', 'phone'] });
  });
}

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

// A long drain: 40 staging uploads over 6 workspaces plus runs, exports and removals.
// Four reasons start collapsed; the panel stays short and Cancel sits in its footer.
test('upgrade-blocked-long', async ({ page, api }) => {
  longDrain(settingsApi(api), 40, 6);
  await shoot(page, paths.upgrade, 'upgrade-blocked-long', {
    viewports: ['desktop', 'phone'],
    ready: async (ready) => {
      await expect(ready.getByText('40 unfinished uploads')).toBeVisible();
    },
  });
});

/**
 * Scrolls a list region part way, as a reader would, and drops focus before the shot.
 *
 * The rows' text sits on fractional pixels (y = n.75), and Chromium can reuse the region's
 * text painted before the scroll: with an identical layout, the glyph rows snapped 1 px up or
 * down in about half the runs while the row boxes stayed put. So once the offset holds and the
 * clock is frozen (no re-read can re-render the list), the region is laid out afresh and
 * scrolled again, so it paints first at the final offset. `thaw` after the shot.
 */
async function scrollRegion(page: Page, label: string, top: number) {
  const region = page.getByRole('region', { name: label, exact: true });
  await place(page, region, top);
  await freeze(page);
  // In one task, so no frame is painted between the fresh layout and the offset.
  await region.evaluate((node, y) => {
    node.style.display = 'none';
    void node.offsetHeight;
    node.style.display = '';
    node.scrollTo(0, y);
  }, top);
  await place(page, region, top);
}

async function place(page: Page, region: Locator, top: number) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  // Re-applied until it holds: a dialog that is still settling can reset the offset.
  await expect(async () => {
    await region.evaluate((node, y) => node.scrollTo(0, y), top);
    await page.waitForTimeout(100);
    expect(await region.evaluate((node) => node.scrollTop)).toBe(top);
  }).toPass();
  await expect(page.getByText(/ of \d+ shown/)).toBeVisible();
}

// The uploads reason expanded: over 8 uploads review in a dialog, scrolled.
test('upgrade-blocked-long-review', async ({ page, api }) => {
  longDrain(settingsApi(api), 40, 6);
  for (const viewport of ['desktop', 'phone'] as const) {
    await page.setViewportSize(viewports[viewport]);
    await page.goto(paths.upgrade);
    await settle(page);
    await page.getByText('40 unfinished uploads').click();
    await page.getByRole('button', { name: 'Review 40 uploads' }).click();
    await expect(page.getByRole('dialog', { name: 'Unfinished uploads (40)' })).toBeVisible();
    await scrollRegion(page, 'Unfinished uploads', 420);
    await capture(page, `upgrade-blocked-long-review-${viewport}`, { viewportOnly: true });
    await thaw(page);
  }
});

// Two reasons start expanded; seven uploads stay inline in a bounded region, scrolled.
test('upgrade-blocked-scroll', async ({ page, api }) => {
  longDrain(settingsApi(api), 7, 2, { runs: 2, exports: 0, removals: 0 });
  for (const viewport of ['desktop', 'phone'] as const) {
    await page.setViewportSize(viewports[viewport]);
    await page.goto(paths.upgrade);
    await settle(page);
    await expect(page.getByRole('region', { name: 'Unfinished uploads', exact: true })).toBeVisible();
    await scrollRegion(page, 'Unfinished uploads', 160);
    await capture(page, `upgrade-blocked-scroll-${viewport}`);
    await thaw(page);
  }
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
  // Check now instead of waiting out the backoff, which may have reached 30 s under load.
  await page.getByRole('button', { name: 'Check now' }).click();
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
