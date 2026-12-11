import { readFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
/** Exercise writes through visible controls; never seed application state directly. */
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} origin
 */
export async function author(page, origin) {
  await page.goto(origin);
  await expect(page.getByRole('heading', { name: 'Create your first organization', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Create organization', exact: true }).click();
  const organization = page.getByRole('dialog', { name: 'New organization', exact: true });
  await organization.getByLabel('Name', { exact: true }).fill('Browser acceptance');
  await organization.getByLabel('Address', { exact: true }).fill('browser-acceptance');
  await organization.getByRole('button', { name: 'Create organization', exact: true }).click();
  await closeEditor(page);
  await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
  const created = page.getByRole('dialog', { name: 'New workspace in Browser acceptance', exact: true });
  await created.getByLabel('Name', { exact: true }).fill('Synthetic workspace');
  await created.getByRole('button', { name: 'Create workspace', exact: true }).click();
  await closeEditor(page);
  await page.getByRole('link', { name: 'Open Synthetic workspace', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic workspace', exact: true })).toBeVisible();
  const workspace = new URL(page.url()).origin + new URL(page.url()).pathname.replace(/\/suites$/, '');
  await page.getByRole('button', { name: 'Write a suite', exact: true }).click();
  await page.getByRole('button', { name: 'Choose k6 load tests', exact: true }).click();
  const suiteDialog = page.getByRole('dialog', { name: 'New k6 suite', exact: true });
  await suiteDialog.getByLabel('Suite name', { exact: true }).fill('Synthetic k6 suite');
  await suiteDialog.getByRole('button', { name: 'Create suite', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic k6 suite', exact: true })).toBeVisible();
  const suite = new URL(page.url()).origin + new URL(page.url()).pathname;
  const source = JSON.parse(await readFile('contracts/fixtures/api/valid/suite-revision.json', 'utf8'));
  const config = source.config;
  config.target = 'http://target:8080';
  config.secrets = [];
  config.requests = [
    {
      id: 'get',
      name: 'Owned request',
      method: 'GET',
      path: '/work',
      query: {},
      headers: {},
      assertions: [{ id: 'required', required: true, kind: 'statusEq', value: 200 }],
    },
  ];
  config.readiness = {
    path: '/ready',
    attempts: 1,
    intervalMs: 0,
    timeoutMs: 1000,
    wallBudgetMs: 1000,
    expectedStatus: 200,
    assertions: [],
  };
  await revision(page, config, 1);
  return { workspace, suite, config };
}
/**
 * @param {import('@playwright/test').Page} page
 */
export async function saveEditor(page) {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
}
/**
 * Closes the editor once its save is confirmed.
 * @param {import('@playwright/test').Page} page
 */
async function closeEditor(page) {
  await expect(page.getByText('Changes saved.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close editor', exact: true }).click();
}
/**
 * @param {import('@playwright/test').Page} page
 * @param {object} config
 * @param {number} ordinal
 */
export async function revision(page, config, ordinal) {
  await page.getByRole('tab', { name: 'Edit', exact: true }).click();
  await page.getByRole('radio', { name: 'Complete configuration JSON', exact: true }).click();
  await page.getByLabel('Complete configuration JSON', { exact: true }).fill(JSON.stringify(config));
  await page.getByRole('button', { name: 'Save revision', exact: true }).click();
  await expect(page.getByText(`Saved as revision ${ordinal}.`, { exact: true })).toBeVisible();
  await revisionItem(page, ordinal);
}

/** @param {import('@playwright/test').Page} page @param {number} ordinal */
export async function revisionItem(page, ordinal) {
  await page.getByRole('tab', { name: /^Revisions\b/ }).click();
  const item = page
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { name: new RegExp(`^Revision ${ordinal}(?: Latest)?$`) }) });
  await expect(item).toBeVisible();
  return item;
}
