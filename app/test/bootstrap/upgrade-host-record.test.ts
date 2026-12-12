import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { UpgradeGate } from '../../src/bootstrap/upgrade-gate.js';
import {
  encodeUpgradeHostRecord,
  parseUpgradeHostRecord,
  readUpgradeHostRecord,
  UPGRADE_HOST_RECORD_FILE,
} from '../../src/bootstrap/upgrade-host-record.js';
import type { UpgradeHostRecord } from '../../src/bootstrap/upgrade-host-record.js';

const operationId = '00000000-0000-4000-8000-0000000000f1';
const record: UpgradeHostRecord = {
  operationId,
  state: 'rolled_back',
  from: '2.0.2',
  to: '2.1.0',
  backupPath: `/home/beetle/upgrade/${operationId}/backup`,
  health: {
    result: 'failed',
    checkedAt: '2026-12-11T10:02:00.000Z',
    elapsedMs: 120000,
    backend: 'passed',
    capabilities: 'failed',
    protocol: 'not_checked',
    authority: 'not_checked',
  },
  cause: 'capabilities_unavailable',
  failedStep: null,
  recordedAt: '2026-12-11T10:03:00.000Z',
};
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'beetle-upgrade-host-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('round-trips the host record and reports it through the gate', async () => {
  expect(await readUpgradeHostRecord(directory)).toBeNull();
  expect((await UpgradeGate.open({ directory })).host()).toBeNull();
  await writeFile(join(directory, UPGRADE_HOST_RECORD_FILE), encodeUpgradeHostRecord(record));
  expect(await readUpgradeHostRecord(directory)).toEqual(record);
  expect((await UpgradeGate.open({ directory, fence: operationId })).host()).toEqual(record);
  expect((await UpgradeGate.open({})).host()).toBeNull();
});

it('refuses unknown fields, free-text causes, other versions and oversized files', async () => {
  const text = (value: unknown) => JSON.stringify(value);
  expect(() => parseUpgradeHostRecord(text({ version: 2, record }))).toThrow('Invalid upgrade host record');
  expect(() => parseUpgradeHostRecord(text({ version: 1, record, extra: 1 }))).toThrow('Invalid');
  expect(() => parseUpgradeHostRecord(text({ version: 1, record: { ...record, cause: 'disk full' } }))).toThrow(
    'Invalid',
  );
  expect(() => parseUpgradeHostRecord(text({ version: 1, record: { ...record, note: 'x' } }))).toThrow('Invalid');
  expect(() => parseUpgradeHostRecord('{')).toThrow('Invalid');
  await writeFile(join(directory, UPGRADE_HOST_RECORD_FILE), ' '.repeat(4097));
  await expect(readUpgradeHostRecord(directory)).rejects.toThrow('Invalid');
  await expect(UpgradeGate.open({ directory })).rejects.toThrow('Invalid');
});

it('reads records written before the history existed and bounds the history', () => {
  const text = (value: unknown) => JSON.stringify({ version: 1, record: value });
  // Version 1 records without `history` stay valid.
  expect(parseUpgradeHostRecord(text(record))).toEqual(record);
  const failure = { state: 'recovery_required', cause: 'restore_mismatch', failedStep: 'rollback' } as const;
  const recovered: UpgradeHostRecord = {
    ...record,
    cause: 'administrator',
    history: [{ state: 'rolling_back', cause: 'capabilities_unavailable', failedStep: null }, failure],
  };
  expect(parseUpgradeHostRecord(text(recovered))).toEqual(recovered);
  expect(() => parseUpgradeHostRecord(text({ ...record, history: Array(5).fill(failure) }))).toThrow('Invalid');
  for (const entry of [
    { ...failure, cause: 'administrator' },
    { ...failure, state: 'rolled_back' },
    { ...failure, note: 'x' },
    { state: 'recovery_required', cause: 'restore_mismatch' },
  ])
    expect(() => parseUpgradeHostRecord(text({ ...record, history: [entry] }))).toThrow('Invalid');
});

it('keeps the largest record, with a full history, within 4 KiB', () => {
  const longest: UpgradeHostRecord = {
    ...record,
    from: 'x'.repeat(64),
    to: 'y'.repeat(64),
    backupPath: '/' + 'p'.repeat(511),
    failedStep: 'activation',
    history: Array(4).fill({ state: 'recovery_required', cause: 'capabilities_unavailable', failedStep: 'activation' }),
  };
  expect(parseUpgradeHostRecord(Buffer.from(encodeUpgradeHostRecord(longest)).toString('utf8'))).toEqual(longest);
  expect(encodeUpgradeHostRecord(longest).byteLength).toBeLessThan(2048);
});
