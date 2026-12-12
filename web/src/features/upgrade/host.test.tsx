// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { UpgradeHostRecord, UpgradeStatus } from '@beetle/contracts/api';
import { validateApi } from '@beetle/contracts/api';
import { json, mount, testClient } from '../../app/test-fixtures.js';
import { routes } from '../../app/routes.js';
import { settings } from '../settings/test-fixtures.js';
import { causeText, failureChain, fixForwardCommand, hostView } from './host.js';
import { upgradeStatus } from './test-fixtures.js';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const operationId = '00000000-0000-4000-8000-0000000000a1';
const passed = {
  result: 'passed',
  checkedAt: '2026-11-18T10:02:00.000Z',
  elapsedMs: 4200,
  backend: 'passed',
  capabilities: 'passed',
  protocol: 'passed',
  authority: 'passed',
} as const;
function host(overrides: Partial<UpgradeHostRecord> = {}): UpgradeHostRecord {
  return {
    operationId,
    state: 'awaiting_activation',
    from: '2.0.0',
    to: '2.1.0',
    backupPath: `/home/beetle/.beetle/upgrade/${operationId}/backup`,
    health: passed,
    cause: null,
    failedStep: null,
    recordedAt: '2026-11-18T10:03:00.000Z',
    ...overrides,
  };
}
const adminAfterFailures = host({
  state: 'rolled_back',
  cause: 'administrator',
  history: [
    { state: 'rolling_back', cause: 'capabilities_unavailable', failedStep: 'health' },
    { state: 'recovery_required', cause: 'restore_mismatch', failedStep: 'rollback' },
  ],
});
const open = (record: UpgradeHostRecord) => upgradeStatus({ phase: 'open', operationId: null, host: record });
const rolledBack = host({
  state: 'rolled_back',
  cause: 'capabilities_unavailable',
  health: { ...passed, result: 'failed', capabilities: 'failed', protocol: 'not_checked', authority: 'not_checked' },
});

function serve(status: UpgradeStatus) {
  let current = status;
  const api = testClient((request) => {
    if (request.path === '/api/v2/settings') return json(settings());
    if (request.path === '/api/v2/installation/upgrade') return json(current);
    if (request.path === '/api/v2/installation/upgrade/activation') {
      current = { ...current, phase: 'activated' };
      return json(current);
    }
    return json({ scope: { kind: 'installation' }, items: [], nextCursor: null });
  });
  mount(api.client, routes.upgradeSettings);
  return api;
}

it('keeps every host fixture inside the public schema', () => {
  for (const status of [upgradeStatus({ host: host() }), open(rolledBack), open(adminAfterFailures)])
    expect(validateApi('UpgradeStatus', status).ok).toBe(true);
});

it('chooses the host panel only for the operation it records', () => {
  expect(hostView(upgradeStatus({ host: host() }))).toBe('awaiting_activation');
  expect(hostView(upgradeStatus({ host: host({ operationId: '00000000-0000-4000-8000-0000000000b2' }) }))).toBeNull();
  expect(hostView(upgradeStatus({ phase: 'activated', host: host() }))).toBe('activated');
  expect(hostView(open(rolledBack))).toBe('rolled_back');
  expect(hostView(open(host({ state: 'activated' })))).toBeNull();
  expect(hostView(open(host({ state: 'recovery_required', failedStep: 'rollback' })))).toBe('recovery_required');
  expect(hostView(upgradeStatus())).toBeNull();
});

it('words every cause plainly and names the fix-forward step', () => {
  expect(causeText('capabilities_unavailable')).not.toMatch(/_/);
  expect(causeText(null)).toMatch(/did not record/);
  expect(fixForwardCommand('health')).toBe('docker compose run --rm setup upgrade rollback');
  expect(fixForwardCommand('rollback')).toBe('docker compose run --rm setup upgrade rollback');
  expect(fixForwardCommand('activation')).toBe('docker compose run --rm setup upgrade activate');
});

it('chains the earlier failures before the outcome, and only when history has some', () => {
  expect(failureChain(adminAfterFailures)).toBe(
    'Health check failed: capabilities unavailable → restore mismatch → rolled back by the administrator',
  );
  expect(failureChain(rolledBack)).toBeNull();
  expect(failureChain(host({ state: 'rolled_back', cause: 'administrator', history: [] }))).toBeNull();
  expect(
    failureChain(
      host({
        state: 'recovery_required',
        failedStep: 'rollback',
        cause: 'restore_mismatch',
        history: [{ state: 'rolling_back', cause: 'backend_not_ready', failedStep: 'health' }],
      }),
    ),
  ).toBe('Health check failed: backend not ready → rollback failed: restore mismatch');
});

it('shows awaiting activation with from → to, the checks, the backup, rollback and Activate', async () => {
  const api = serve(upgradeStatus({ host: host() }));
  expect(await screen.findByText('Awaiting activation')).toBeVisible();
  expect(screen.getByText(/^2\.0\.0 → 2\.1\.0 is running behind the pause and passed its health check/)).toBeVisible();
  const checks = screen.getByRole('list', { name: 'Health checks' });
  expect(within(checks).getAllByText('Passed')).toHaveLength(4);
  expect(screen.getByText(/Checked at .* in 4\.2 s/)).toBeVisible();
  expect(screen.getByText(host().backupPath)).toBeVisible();
  const panel = screen.getByRole('region', { name: 'Awaiting activation' });
  expect(within(panel).getByText('docker compose run --rm setup upgrade rollback')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Activate…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Activate this release' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Activate' }));
  expect(await screen.findByText('Activated')).toBeVisible();
  expect(api.records.find((record) => record.path.endsWith('/activation'))?.body).toMatchObject({ operationId });
});

it('reports a rollback: restored, why, the failed check, the pause lifted and how to start the previous release', async () => {
  serve(open(rolledBack));
  expect(await screen.findByText('Previous release restored from the backup')).toBeVisible();
  expect(screen.getByText(/did not report what it can run\. The pause is lifted/)).toBeVisible();
  expect(screen.getByText('docker compose -f docker-compose.previous.yml up -d --no-build')).toBeVisible();
  expect(screen.queryByText('What went wrong')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Failed health check'));
  const checks = screen.getByRole('list', { name: 'Health checks' });
  expect(within(checks).getByText('Failed')).toBeVisible();
  expect(within(checks).getAllByText('Not checked')).toHaveLength(2);
  // The open phase's controls stay below it.
  expect(screen.getByRole('button', { name: 'Prepare upgrade…' })).toBeEnabled();
});

it('gives the earlier failures as the reason for an administrator’s rollback', async () => {
  serve(open(adminAfterFailures));
  expect(await screen.findByText('Previous release restored from the backup')).toBeVisible();
  expect(
    screen.getByText(/did not report what it can run\. An administrator then rolled the upgrade back\. The pause/),
  ).toBeVisible();
  expect(
    screen.getByText(
      'Health check failed: capabilities unavailable → restore mismatch → rolled back by the administrator',
    ),
  ).toBeVisible();
});

it.each([
  ['health', 'candidate_stop_failed', 'rollback'],
  ['rollback', 'backup_invalid', 'rollback'],
  ['rollback', 'restore_mismatch', 'rollback'],
  ['activation', 'images_moved', 'activate'],
] as const)('shows recovery after %s (%s) with the fix-forward command', async (failedStep, cause, step) => {
  serve(open(host({ state: 'recovery_required', failedStep, cause, health: null })));
  expect(await screen.findByText('The upgrade needs recovery on the host')).toBeVisible();
  expect(screen.getByText(new RegExp(`failed\\. ${causeText(cause).replace(/[.’]/g, '.')}`))).toBeVisible();
  const panel = screen.getByRole('region', { name: 'The upgrade needs recovery on the host' });
  expect(within(panel).getByText(`docker compose run --rm setup upgrade ${step}`)).toBeVisible();
  expect(screen.queryByText('Prepare upgrade…')).not.toBeInTheDocument();
});
