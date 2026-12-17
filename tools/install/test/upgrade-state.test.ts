import { expect, it } from 'vitest';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateState, stateBlockers, stateFormats, stateVersion } from '../upgrade/state.js';
import type { StateFormat } from '../upgrade/state.js';
import { code, setup, snapshot } from './upgrade-fixture.js';
import { readInstalled } from '../upgrade/apply.js';
import { capture } from '../src/capture.js';

it('chains every format from the floor to the current version, with steps only where the services read it first', () => {
  const ids = stateFormats.map((format) => format.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const format of stateFormats) {
    // Rule 1: each version above the floor's is one numbered step; Rule 2: none is removed above the floor.
    expect(format.floor).toBeGreaterThanOrEqual(1);
    expect(format.current, format.id).toBe(format.floor + format.steps.length);
    expect(
      format.steps.map((step) => step.from),
      format.id,
    ).toEqual(format.steps.map((_, index) => format.floor + index));
    // A format the installer or a lease reads first needs that reader to decode from the floor
    // first; the selector's reader does, as the next test proves.
    if (format.stage !== 'services' && !readerDecodesFromFloor.has(format.id))
      expect(format.steps, format.id).toEqual([]);
  }
});
/** Installer- or lease-stage formats whose reader is proven below to decode every version from the floor. */
const readerDecodesFromFloor = new Set(['selector']);

it('moves a floor selector through version 2 to 3, which the installer reads at every version from the floor', async () => {
  const e = await setup();
  const selector = stateFormats.find((format) => format.id === 'selector')!;
  const path = selector.path(e.root);
  const current = (await e.selector()) as Record<string, unknown>;
  expect(current.version).toBe(3);
  expect(Object.hasOwn(current, 'stores')).toBe(false);
  expect(Object.hasOwn(current, 'sensors')).toBe(false);
  const floor = { ...current, version: selector.floor };
  await writeFile(path, JSON.stringify(floor));
  // The installer reads the floor's selector, and version 2's, before the steps run (`readInstalled`).
  expect((await readInstalled(capture(e.request, e.context()))).receipt.version).toBe(1);
  expect(await stateBlockers(e.root)).toEqual([]);
  expect(await migrateState(e.root)).toBe(true);
  expect(await e.selector()).toEqual({ ...floor, version: 3 });
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect((await readInstalled(capture(e.request, e.context()))).receipt.version).toBe(3);
  expect(await migrateState(e.root)).toBe(false);
  await writeFile(path, JSON.stringify({ ...floor, version: 2 }));
  expect((await readInstalled(capture(e.request, e.context()))).receipt.version).toBe(2);
  expect(await migrateState(e.root)).toBe(true);
  expect(await e.selector()).toEqual({ ...floor, version: 3 });
  // A version 1 selector never carries a binding, and a version 2 one never a sensor policy;
  // each step refuses one rather than keep it.
  await writeFile(path, JSON.stringify({ ...floor, stores: { artefacts: {} } }));
  expect(await code(migrateState(e.root))).toBe('recovery_required');
  const sensors = { version: 1, operationId: '00000000-0000-4000-8000-0000000000c1', requiredSensors: [], thermal: null };
  await writeFile(path, JSON.stringify({ ...floor, version: 2, sensors }));
  expect(await code(migrateState(e.root))).toBe('recovery_required');
});

async function scratchRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'beetle-state-'));
}
const jsonFormat = (steps: StateFormat['steps'], current = 1 + steps.length): StateFormat => ({
  id: 'example-json',
  path: (root) => join(root, 'example.json'),
  kind: 'json',
  stage: 'services',
  floor: 1,
  current,
  steps,
});
const sqliteFormat = (steps: StateFormat['steps']): StateFormat => ({
  id: 'example-sqlite',
  path: (root) => join(root, 'example.sqlite'),
  kind: 'sqlite',
  stage: 'services',
  floor: 1,
  current: 1 + steps.length,
  steps,
});
function userVersion(path: string, value?: number): number {
  const db = new DatabaseSync(path);
  try {
    if (value !== undefined) db.exec(`PRAGMA user_version=${value}`);
    return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  } finally {
    db.close();
  }
}

it('runs each pending step once, in order, and resumes after a crash between steps', async () => {
  const root = await scratchRoot();
  await writeFile(join(root, 'example.json'), JSON.stringify({ version: 1, name: 'a' }));
  userVersion(join(root, 'example.sqlite'), 1);
  const calls: string[] = [];
  let crash = true;
  const json = jsonFormat([
    {
      from: 1,
      async apply(path) {
        calls.push('json 1');
        const value = JSON.parse(await readFile(path, 'utf8')) as { name: string };
        await writeFile(path, JSON.stringify({ version: 2, names: [value.name] }));
      },
    },
    {
      from: 2,
      async apply(path) {
        calls.push('json 2');
        if (crash) throw new Error('crash');
        const value = JSON.parse(await readFile(path, 'utf8')) as { names: string[] };
        await writeFile(path, JSON.stringify({ version: 3, names: value.names, kept: true }));
      },
    },
  ]);
  const sqlite = sqliteFormat([
    {
      from: 1,
      async apply(path) {
        calls.push('sqlite 1');
        userVersion(path, 2);
      },
    },
  ]);
  await expect(migrateState(root, [json, sqlite])).rejects.toThrow('crash');
  expect(await stateVersion(json, root)).toBe(2);
  crash = false;
  expect(await migrateState(root, [json, sqlite])).toBe(true);
  expect(calls).toEqual(['json 1', 'json 2', 'json 2', 'sqlite 1']);
  expect(JSON.parse(await readFile(join(root, 'example.json'), 'utf8'))).toEqual({
    version: 3,
    names: ['a'],
    kept: true,
  });
  expect(userVersion(join(root, 'example.sqlite'))).toBe(2);
  // Everything current: nothing runs, and the receipt records no `state` step.
  expect(await migrateState(root, [json, sqlite])).toBe(false);
  expect(calls).toHaveLength(4);
});

it('refuses a step that does not land on the next version, and a version with no step', async () => {
  const root = await scratchRoot();
  await writeFile(join(root, 'example.json'), JSON.stringify({ version: 1 }));
  const wrong = jsonFormat([{ from: 1, apply: (path) => writeFile(path, JSON.stringify({ version: 3 })) }], 2);
  expect(await code(migrateState(root, [wrong]))).toBe('recovery_required');
  await writeFile(join(root, 'example.json'), JSON.stringify({ version: 1 }));
  expect(await code(migrateState(root, [jsonFormat([], 2)]))).toBe('recovery_required');
});

it('names a format outside the floor’s to the current version, and skips absent ones', async () => {
  const root = await scratchRoot();
  expect(await stateBlockers(root, [jsonFormat([])])).toEqual([]);
  for (const [text, blocked] of [
    [JSON.stringify({ version: 1 }), false],
    [JSON.stringify({ version: 2 }), true],
    [JSON.stringify({ version: 0 }), true],
    ['{', true],
    [JSON.stringify({ name: 'no version' }), true],
  ] as const) {
    await writeFile(join(root, 'example.json'), text);
    expect(await stateBlockers(root, [jsonFormat([])])).toEqual(blocked ? ['state_schema'] : []);
  }
  userVersion(join(root, 'example.sqlite'), 5);
  expect(await stateBlockers(root, [sqliteFormat([])])).toEqual(['state_schema']);
});

it('reads every format of a fresh installation at its current version', async () => {
  const e = await setup();
  for (const format of stateFormats) {
    const version = await stateVersion(format, e.root);
    if (version !== undefined) expect(version, format.id).toBe(format.current);
  }
  expect(await stateBlockers(e.root)).toEqual([]);
});

it('refuses an installation whose backend files are newer than this release reads, before writing', async () => {
  const e = await setup();
  e.movePins();
  const control = stateFormats.find((format) => format.id === 'upgrade-control')!;
  await writeFile(
    control.path(e.root),
    JSON.stringify({ version: control.current + 1, drain: null, activations: [] }),
  );
  const before = await snapshot(e.root);
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:state_schema');
  expect(await snapshot(e.root)).toEqual(before);
  expect(await e.run('status')).toMatchObject({ status: 'none' });
});
