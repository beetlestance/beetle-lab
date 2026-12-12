import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configurationStatePath } from '../src/configuration.js';
import { releaseIdentity, schemaBlockers } from '../src/release.js';
import type { ReleaseIdentity } from '../src/release.js';
import { code, setup, snapshot } from './upgrade-fixture.js';

const identity: ReleaseIdentity = Object.freeze({
  release: '2.1.0',
  upgradesFrom: '2.0.2',
  schemas: { metadata: 48, journal: 32, recoveryControl: 2 },
  predecessorSchemas: { metadata: 47, journal: 31, recoveryControl: 1 },
});
const current = { metadata: 48, journal: 32, recoveryControl: 2 };
const previous = { metadata: 47, journal: 31, recoveryControl: 1 };

it('declares the predecessor schema versions in the bundle', () => {
  const { predecessorSchemas, schemas } = releaseIdentity;
  for (const value of [predecessorSchemas, schemas])
    expect(Object.keys(value).sort()).toEqual(['journal', 'metadata', 'recoveryControl']);
  expect(Object.values(predecessorSchemas).every((value) => Number.isSafeInteger(value) && value > 0)).toBe(true);
});

it('holds each store of a named release to that release’s schema', () => {
  expect(schemaBlockers('2.0.2', previous, identity)).toEqual([]);
  expect(schemaBlockers('2.1.0', current, identity)).toEqual([]);
  expect(schemaBlockers('2.0.2', current, identity)).toEqual([
    'metadata_schema',
    'journal_schema',
    'recovery_control_schema',
  ]);
  expect(schemaBlockers('2.1.0', { ...current, journal: 31 }, identity)).toEqual(['journal_schema']);
  expect(schemaBlockers('2.0.2', { recoveryControl: 3 }, identity)).toEqual(['recovery_control_schema']);
  // An unnamed installation keeps the cold inspection's ranges; recovery control is one of two.
  expect(schemaBlockers(undefined, { metadata: 30, journal: 27, recoveryControl: 1 }, identity)).toEqual([]);
  expect(schemaBlockers(undefined, { recoveryControl: 3 }, identity)).toEqual(['recovery_control_schema']);
  // An unsupported release is named by releaseBlockers alone.
  expect(schemaBlockers('1.9.0', { metadata: 1 }, identity)).toEqual([]);
});

function userVersion(path: string, value: number): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA user_version=${value}`);
  } finally {
    db.close();
  }
}
async function recordRelease(root: string, release: string): Promise<void> {
  const selector = JSON.parse(await readFile(configurationStatePath(root), 'utf8')) as Record<string, unknown>;
  await writeFile(configurationStatePath(root), JSON.stringify({ ...selector, release }));
}

it('refuses a predecessor whose metadata schema differs from the declared one, before writing', async () => {
  const e = await setup();
  e.movePins();
  await recordRelease(e.root, releaseIdentity.upgradesFrom);
  userVersion(e.metadataPath, releaseIdentity.predecessorSchemas.metadata - 1);
  const before = await snapshot(e.root);
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:metadata_schema');
  expect(await snapshot(e.root)).toEqual(before);
  expect(await e.run('status')).toMatchObject({ status: 'none' });
});

it('names a recovery-control schema mismatch before taking its lease', async () => {
  const e = await setup();
  e.movePins();
  const control = join(e.installed.paths.backendData, 'recovery-control.sqlite');
  userVersion(control, releaseIdentity.schemas.recoveryControl + 1);
  const before = await snapshot(e.root);
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:recovery_control_schema');
  expect(await snapshot(e.root)).toEqual(before);
  userVersion(control, releaseIdentity.schemas.recoveryControl);
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
});
