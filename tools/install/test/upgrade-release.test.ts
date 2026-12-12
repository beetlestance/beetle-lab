import { expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configurationStatePath } from '../src/configuration.js';
import { compareReleases, releaseBlockers, releaseIdentity, schemaBlockers } from '../src/release.js';
import type { ReleaseIdentity } from '../src/release.js';
import { code, setup, snapshot } from './upgrade-fixture.js';

const identity: ReleaseIdentity = Object.freeze({
  release: '2.3.0',
  floor: '2.0.2',
  schemas: { metadata: 50, journal: 33, recoveryControl: 2 },
  floorSchemas: { metadata: 47, journal: 31, recoveryControl: 1 },
});
const current = { metadata: 50, journal: 33, recoveryControl: 2 };
const floor = { metadata: 47, journal: 31, recoveryControl: 1 };

it('declares the floor and its schema versions in the bundle, at or below this release', () => {
  const { floorSchemas, schemas, floor: declared, release } = releaseIdentity;
  for (const value of [floorSchemas, schemas])
    expect(Object.keys(value).sort()).toEqual(['journal', 'metadata', 'recoveryControl']);
  for (const key of ['metadata', 'journal', 'recoveryControl'] as const) {
    expect(Number.isSafeInteger(floorSchemas[key]) && floorSchemas[key] > 0).toBe(true);
    expect(floorSchemas[key]).toBeLessThanOrEqual(schemas[key]);
  }
  expect(compareReleases(declared, release)).toBeLessThanOrEqual(0);
});

it('orders release names by semantic-version precedence', () => {
  const ordered = [
    '1.9.0',
    '2.0.2-rc.1',
    '2.0.2-rc.2',
    '2.0.2-rc.10',
    '2.0.2',
    '2.0.10',
    '2.1.0-alpha',
    '2.1.0-alpha.1',
    '2.1.0',
  ];
  for (let i = 0; i < ordered.length; i += 1)
    for (let j = 0; j < ordered.length; j += 1)
      expect(Math.sign(compareReleases(ordered[i]!, ordered[j]!))).toBe(Math.sign(i - j));
});

it('accepts every release from the floor up to this one, and refuses the rest', () => {
  for (const name of ['2.0.2', '2.0.3', '2.1.0', '2.2.5', '2.3.0-rc.1', '2.3.0'])
    expect(releaseBlockers(name, identity)).toEqual([]);
  for (const name of ['1.9.0', '2.0.1', '2.0.2-rc.1', '2.3.1', '3.0.0'])
    expect(releaseBlockers(name, identity)).toEqual(['release_not_supported']);
  // An installation from before releases were recorded is left to the schema checks.
  expect(releaseBlockers(undefined, identity)).toEqual([]);
});

it('accepts each store of a release in range at any schema from the floor’s to this release’s', () => {
  expect(schemaBlockers('2.0.2', floor, identity)).toEqual([]);
  expect(schemaBlockers('2.3.0', current, identity)).toEqual([]);
  // A release between the two may carry any schema in between; the chain migrates it forward.
  expect(schemaBlockers('2.1.0', { metadata: 48, journal: 31, recoveryControl: 2 }, identity)).toEqual([]);
  expect(schemaBlockers('2.0.2', current, identity)).toEqual([]);
  expect(schemaBlockers('2.1.0', { metadata: 46, journal: 34, recoveryControl: 0 }, identity)).toEqual([
    'metadata_schema',
    'journal_schema',
    'recovery_control_schema',
  ]);
  expect(schemaBlockers('2.3.0', { recoveryControl: 3 }, identity)).toEqual(['recovery_control_schema']);
  // An unnamed installation keeps the cold inspection's ranges; recovery control is in range.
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

it('refuses a floor installation whose metadata schema is below the floor’s, before writing', async () => {
  const e = await setup();
  e.movePins();
  await recordRelease(e.root, releaseIdentity.floor);
  userVersion(e.metadataPath, releaseIdentity.floorSchemas.metadata - 1);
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
