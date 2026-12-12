import { expect, it } from 'vitest';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { writeUpgradeControl } from '../../../app/src/bootstrap/upgrade-control.js';
import { readUpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { agentId, code, engineId, nextAgent, prepared, setup, snapshot } from './upgrade-fixture.js';
import type { Setup } from './upgrade-fixture.js';

/** Fault-injected evidence that rollback restores every part, or leaves the root untouched. */
const parts = (files: Record<string, string>) => [...new Set(Object.keys(files).map((path) => path.split(sep)[0]!))];
const operationDirectory = (e: Setup, operationId: string) => join(e.outside, 'upgrade', operationId);
async function backupFile(e: Setup, operationId: string): Promise<string> {
  const data = join(operationDirectory(e, operationId), 'backup', 'data');
  const canary = (await readdir(data, { recursive: true })).find((path) => path.endsWith('history-canary'));
  return join(data, canary!);
}

it('restores each part of the root changed after the backup', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  const { operationId } = await prepared(e);
  // Every top-level directory of the root: data, configuration, credentials, control, staging.
  const changed = parts(before).filter((part) => Object.keys(before).some((path) => path.startsWith(part + sep)));
  expect(changed.length).toBeGreaterThan(2);
  for (const part of changed) await writeFile(join(e.root, part, 'written-after-backup'), 'stray', { mode: 0o600 });
  await writeFile(join(e.installed.paths.backendData, 'history-canary'), 'changed', { mode: 0o600 });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', operationId, cause: 'administrator' });
  const restored = await snapshot(e.root);
  for (const part of changed) {
    const of = (files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).filter(([path]) => path === part || path.startsWith(part + sep)));
    expect(of(restored), part).toEqual(of(before));
  }
  expect(restored).toEqual(before);
  expect(await e.loaded()).toEqual({ agent: agentId, engine: engineId });
});

it('refuses a restore that differs from the manifest and leaves the root untouched', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  const { operationId } = await prepared(e);
  const upgraded = await snapshot(e.root);
  const tampered = await backupFile(e, operationId!);
  const original = await readFile(tampered);
  await writeFile(tampered, 'tampered', { mode: 0o600 });
  expect(await code(e.run('rollback'))).toBe('recovery_required');
  expect(await snapshot(e.root)).toEqual(upgraded);
  expect(await stat(join(operationDirectory(e, operationId!), 'restore.partial')).catch(() => null)).toBeNull();
  expect(await e.run('status')).toMatchObject({
    status: 'recovery_required',
    failedStep: 'rollback',
    cause: 'restore_mismatch',
  });
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'recovery_required',
    failedStep: 'rollback',
    cause: 'restore_mismatch',
  });
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:recovery_required');
  // Fix forward: once the backup is repaired, the same command restores it.
  await writeFile(tampered, original, { mode: 0o600 });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', cause: 'administrator' });
  expect(await snapshot(e.root)).toEqual(before);
});

it('refuses a backup whose seal does not match before touching the root', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  const upgraded = await snapshot(e.root);
  const manifest = join(operationDirectory(e, operationId!), 'backup', 'manifest.json');
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"version":1', '"version":2'), { mode: 0o600 });
  expect(await code(e.run('rollback'))).toBe('recovery_required');
  expect(await snapshot(e.root)).toEqual(upgraded);
  expect(await e.run('status')).toMatchObject({
    status: 'recovery_required',
    failedStep: 'rollback',
    cause: 'backup_invalid',
  });
  expect(await e.loaded()).toMatchObject({ agent: nextAgent });
});

it('refuses rollback after host activation and leaves the activated root', async () => {
  const e = await setup();
  await prepared(e);
  expect(await e.run('activate')).toMatchObject({ status: 'activated' });
  const activated = await snapshot(e.root);
  expect(await code(e.run('rollback'))).toBe('upgrade_blocked:activated');
  expect(await snapshot(e.root)).toEqual(activated);
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({ state: 'activated' });
});

it('records an activation that fails after the app activated, refuses rollback, and retries activate', async () => {
  const e = await setup();
  const { operationId } = await prepared(e);
  await writeUpgradeControl(e.installed.paths.backendData, {
    version: 1,
    drain: null,
    activations: [{ operationId: operationId!, activatedAt: '2026-12-11T10:00:00.000Z' }],
  });
  e.movePins('sha256:' + '1'.repeat(64));
  expect(await code(e.run('activate'))).toBe('recovery_required');
  expect(await e.run('status')).toMatchObject({
    status: 'recovery_required',
    failedStep: 'activation',
    cause: 'images_moved',
  });
  expect(await code(e.run('rollback'))).toBe('upgrade_blocked:activated');
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:recovery_required');
  // Fix forward: with the prepared images back, activate completes.
  e.movePins();
  expect(await e.run('activate')).toMatchObject({ status: 'activated', operationId });
  const status = await e.run('status');
  expect(status).not.toHaveProperty('failedStep');
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'activated',
    cause: null,
    failedStep: null,
    history: [{ state: 'recovery_required', cause: 'images_moved', failedStep: 'activation' }],
  });
});

it('keeps the health failure and the failed restore when the administrator rolls back to recover', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  e.movePins();
  let tampered: { path: string; original: Buffer } | undefined;
  // The backup is sealed before the check; corrupt it while the candidate runs.
  e.candidate.start = async () => {
    const directory = join(e.outside, 'upgrade');
    const operation = (await readdir(directory)).find((name) => name !== 'receipt.json')!;
    const path = await backupFile(e, operation);
    tampered = { path, original: await readFile(path) };
    await writeFile(path, 'tampered', { mode: 0o600 });
  };
  e.candidate.round = (base) => ({ ...base, capabilities: { status: 503, body: null } });
  expect(await code(e.run('prepare'))).toBe('recovery_required');
  const failedCheck = { state: 'rolling_back', cause: 'capabilities_unavailable', failedStep: null };
  expect(await e.run('status')).toMatchObject({
    status: 'recovery_required',
    failedStep: 'rollback',
    cause: 'restore_mismatch',
    history: [failedCheck],
  });
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'recovery_required',
    cause: 'restore_mismatch',
    history: [failedCheck],
  });
  await writeFile(tampered!.path, tampered!.original, { mode: 0o600 });
  const history = [failedCheck, { state: 'recovery_required', cause: 'restore_mismatch', failedStep: 'rollback' }];
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', cause: 'administrator', history });
  expect(await snapshot(e.root)).toEqual(before);
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'rolled_back',
    cause: 'administrator',
    health: { result: 'failed', capabilities: 'failed' },
    history,
  });
});
