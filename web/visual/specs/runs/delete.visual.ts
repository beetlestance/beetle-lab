import type { Page } from '@playwright/test';
import { capture, expect, settle, test, viewports } from '../../harness.js';
import { signedIn } from '../../world/index.js';
import { installResultPage, pinned, resultPagePath, unpinned } from '../../world/runs/delete.js';
import { runOf } from '../../world/runs/list.js';

const ready = async (page: Page) => {
  await expect(page.getByRole('button', { name: 'Delete run…' })).toBeVisible();
  await page.waitForLoadState('networkidle');
};

test.beforeEach(async ({ page, api }) => {
  signedIn(api);
  await page.setViewportSize(viewports.desktop);
});

// A failed run keeps Delete in the header's More actions menu.
const readyFailed = async (page: Page) => {
  await expect(page.getByText('More actions', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
};

test('delete-run', async ({ page, api }) => {
  installResultPage(api, unpinned);
  await page.goto(resultPagePath(unpinned.short));
  await settle(page, readyFailed);
  await page.getByText('More actions', { exact: true }).click();
  await page.getByRole('button', { name: 'Delete run…' }).click();
  await page.getByRole('button', { name: 'Preview this run deletion' }).click();
  await expect(page.getByRole('button', { name: 'Keep run' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete run', exact: true })).toBeEnabled();
  await page.waitForLoadState('networkidle');
  await capture(page, 'delete-run-desktop', { viewportOnly: true });
});

test('delete-run-pinned', async ({ page, api }) => {
  installResultPage(api, pinned, runOf(pinned));
  await page.goto(resultPagePath(pinned.short));
  await settle(page, ready);
  await page.getByRole('button', { name: 'Delete run…' }).click();
  await expect(page.getByText(/is pinned, so retention keeps it/)).toBeVisible();
  await capture(page, 'delete-run-pinned-desktop', { viewportOnly: true });
});
