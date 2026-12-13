import { expect, it, vi } from 'vitest';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readUpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { explainUpgradeRequired, RolledBackError } from '../compose/previous.js';
import { ProvisionError } from '../types.js';
import { upgradeNative } from '../upgrade/files.js';
import { readLastUpgrade } from '../upgrade/host-record.js';
import { archiveUpgradeReceipt, readUpgradeReceipt } from '../upgrade/receipt.js';
import type { UpgradeReceipt } from '../upgrade/receipt.js';
import { agentId, code, engineId, prepared, setup } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';
import { captureAs, readAs } from './upgrade-receipt-replay.js';

/**
 * After a rollback the restored release reads the upgrade directory with its own exact field
 * lists (`setup origin`, `setup upgrade`, the startup hint). The receipt therefore leaves
 * `receipt.json` once the rollback ends, archived under its operation, while this release
 * still reports the outcome from the archived copy.
 */
const upgrade = (e: Setup) => join(e.outside, 'upgrade');
const archived = (e: Setup, operationId: string) => join(upgrade(e), operationId, 'receipt.json');
const present = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
async function expectReadableByPublished(e: Setup): Promise<void> {
  for (const release of ['2.0.2', '2.1.0'] as const) expect(await readAs(release, upgrade(e)), release).toBeUndefined();
}
/** Fails the move of the finished receipt into its operation directory, once. */
function failArchive() {
  const rename = upgradeNative.rename;
  return vi.spyOn(upgradeNative, 'rename').mockImplementation(async (from, to) => {
    if (String(from).endsWith(join('upgrade', 'receipt.json')) && String(to).endsWith('receipt.json'))
      throw new Error('synthetic kill before the archive');
    return rename(from, to);
  });
}

it('leaves nothing a published release cannot read after a rollback, and still reports it', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId, cause: 'administrator' });
  expect(await present(join(upgrade(e), 'receipt.json'))).toBe(false);
  await expectReadableByPublished(e);
  // What used to stay in place: 2.0.2 refuses its `release` and `health`, 2.1.0 a `state` step.
  const copy = JSON.parse(await readFile(archived(e, operationId!), 'utf8'));
  expect(copy).toMatchObject({ phase: 'rolled_back', operationId, cause: 'administrator' });
  expect(() => captureAs('2.0.2', copy)).toThrow(ProvisionError);
  expect(captureAs('2.1.0', copy)).toEqual(copy);
  expect(() => captureAs('2.1.0', { ...copy, steps: ['configuration', 'state', 'journal'] })).toThrow(ProvisionError);
  // This release still finds the outcome: status, a rerun, the startup hint and the app's record.
  const status = await e.run('status');
  expect(status).toMatchObject({ status: 'rolled_back', operationId, cause: 'administrator', steps: copy.steps });
  expect(await e.run('rollback')).toEqual(status);
  const hint = await explainUpgradeRequired(e.outside, e.root, new ProvisionError('upgrade_required')).catch(
    (error: unknown) => error,
  );
  expect(hint).toBeInstanceOf(RolledBackError);
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    operationId,
    state: 'rolled_back',
    cause: 'administrator',
  });
  expect(await e.loaded()).toEqual({ agent: agentId, engine: engineId });
  // A new upgrade starts from the archived outcome and leaves it in place.
  const next = await e.run('prepare');
  expect(next).toMatchObject({ status: 'awaiting_activation' });
  expect(next.operationId).not.toBe(operationId);
  expect(await present(archived(e, operationId!))).toBe(true);
});

it('archives after a failed health check, keeping the cause for status', async () => {
  const e = await setup();
  e.movePins();
  e.candidate.round = (base) => ({ ...base, capabilities: { status: 503, body: null } });
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:health_check,capabilities_unavailable');
  await expectReadableByPublished(e);
  expect(await e.run('status')).toMatchObject({
    status: 'rolled_back',
    cause: 'capabilities_unavailable',
    health: { result: 'failed' },
  });
  // A rerun by the administrator keeps the check's cause.
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', cause: 'capabilities_unavailable' });
});

it('completes the archive when rerun after a kill between the final receipt and the move', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const failure = failArchive();
  await expect(e.run('rollback')).rejects.toThrow('synthetic');
  failure.mockRestore();
  // The window: the receipt says rolled_back in place, as every release before this one left it.
  expect(await readUpgradeReceipt(upgrade(e))).toMatchObject({ phase: 'rolled_back', operationId });
  await expect(readAs('2.0.2', upgrade(e))).rejects.toThrow(ProvisionError);
  expect(await e.run('status')).toMatchObject({ status: 'rolled_back', operationId });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId, cause: 'administrator' });
  await expectReadableByPublished(e);
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId });
  expect(await e.run('status')).toMatchObject({ status: 'rolled_back', operationId });
});

it('prepares again after a kill before the move, archiving the old receipt first', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const failure = failArchive();
  await expect(e.run('rollback')).rejects.toThrow('synthetic');
  failure.mockRestore();
  const next = await e.run('prepare');
  expect(next).toMatchObject({ status: 'awaiting_activation' });
  expect(next.operationId).not.toBe(operationId);
  expect(JSON.parse(await readFile(archived(e, operationId!), 'utf8'))).toMatchObject({ phase: 'rolled_back' });
});

it('is complete when killed after the move but before the directories are synced', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const rename = upgradeNative.rename;
  const open = upgradeNative.open;
  let moved = false;
  vi.spyOn(upgradeNative, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(to) === archived(e, operationId!)) moved = true;
  });
  vi.spyOn(upgradeNative, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
    if (moved) throw new Error('synthetic kill before the directory sync');
    return open(...args);
  });
  await expect(e.run('rollback')).rejects.toThrow('synthetic');
  vi.restoreAllMocks();
  await expectReadableByPublished(e);
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId, cause: 'administrator' });
  expect(await e.run('status')).toMatchObject({ status: 'rolled_back', operationId });
});

it('resumes a rollback killed before its host record, then archives', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const rename = upgradeNative.rename;
  vi.spyOn(upgradeNative, 'rename').mockImplementation(async (from, to) => {
    if (String(to).endsWith('upgrade-host.json')) throw new Error('synthetic kill before the host record');
    return rename(from, to);
  });
  await expect(e.run('rollback')).rejects.toThrow('synthetic');
  vi.restoreAllMocks();
  expect(await e.run('status')).toMatchObject({ status: 'rolling_back', operationId });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId });
  await expectReadableByPublished(e);
  expect(await e.run('status')).toMatchObject({ status: 'rolled_back', operationId });
});

it('never archives the receipt of another operation, nor one still open', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const receipt = (await readUpgradeReceipt(upgrade(e)))!;
  const other = { ...receipt, operationId: crypto.randomUUID(), phase: 'rolled_back' } as UpgradeReceipt;
  expect(await code(archiveUpgradeReceipt(upgrade(e), other))).toBe('recovery_required');
  expect(await code(archiveUpgradeReceipt(upgrade(e), receipt))).toBe('recovery_required');
  expect(await readUpgradeReceipt(upgrade(e))).toMatchObject({ operationId, phase: 'awaiting_activation' });
});

it('reports none when the archived outcome is one this release cannot read', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  await e.run('rollback');
  // A later release's receipt, archived by its rollback to this one.
  const copy = JSON.parse(await readFile(archived(e, operationId!), 'utf8'));
  await writeFile(archived(e, operationId!), JSON.stringify({ ...copy, laterField: true }), { mode: 0o600 });
  expect(await readLastUpgrade(upgrade(e), e.root)).toBeUndefined();
  expect(await e.run('status')).toMatchObject({ status: 'none' });
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
});
