import { expect, it, vi } from 'vitest';
import { copyFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startupFailureMessage } from '../../src/bootstrap/failure.js';
import { METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import { asSchema33 } from './legacy030.js';
import { storageFixture, seed, createFolder } from './fixture.js';

const fixture = storageFixture();
let scripts = 0;
async function worker(body: string): Promise<URL> {
  const entry = join(fixture.root(), `startup-${++scripts}.mjs`);
  await writeFile(entry, `import {parentPort} from 'node:worker_threads';
    const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);\n${body}`);
  return pathToFileURL(entry);
}
/** Real worker killed inside the step that sets `version`, after its SQL and before COMMIT. */
function killedInside(version: number): Promise<URL> {
  return worker(`const {DatabaseSync} = await import('node:sqlite'); const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      const value = exec.call(this, sql);
      if (/user_version=${version}(?![0-9])/u.test(sql)) process.exit(1);
      return value;
    };
    await import(${JSON.stringify(fixture.workerUrl().href)});`);
}
function version(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Number(db.prepare('PRAGMA user_version').get()?.user_version); } finally { db.close(); }
}
function dump(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const schema = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex%' ORDER BY type,name").all();
    const tables = schema.filter(row => row.type === 'table').map(row => String(row.name));
    return { schema, rows: tables.map(table => ({ table,
      rows: db.prepare(`SELECT * FROM "${table}"`).all().map(row => JSON.stringify(row)).sort() })) };
  } finally { db.close(); }
}

it('renews the startup deadline on each progress message, past five seconds in total', async () => {
  const workerUrl = await worker(`for (let step = 0; step < 4; step++) { parentPort.postMessage({kind:'progress'}); wait(1800); }
    parentPort.on('message', () => {}); parentPort.postMessage({kind:'ready'});`);
  const started = performance.now();
  const metadata = await fixture.open(undefined, { workerUrl });
  expect(performance.now() - started).toBeGreaterThan(5000);
  await metadata.abort(); fixture.handles.delete(metadata);
}, 15000);

it('fails startup five seconds after the last progress and names slow or stalled storage', async () => {
  const workerUrl = await worker(`parentPort.postMessage({kind:'progress'}); wait(2500);
    parentPort.postMessage({kind:'progress'}); parentPort.on('message', () => {});`);
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const started = performance.now();
    const error = await fixture.open(undefined, { workerUrl }).catch((value: unknown) => value);
    expect(performance.now() - started).toBeGreaterThanOrEqual(7500);
    expect(error).toMatchObject({ code: 'unavailable', message: 'Storage unavailable', cause: { code: 'startup_timeout' } });
    expect(JSON.parse(String(sink.mock.calls[0]?.[0]))).toMatchObject({ component: 'metadata', reason: 'startup_timeout' });
    expect(startupFailureMessage(error)).toContain('slow or stalled');
    expect(startupFailureMessage(new Error('other'))).toContain('Check installation configuration and storage');
  } finally { sink.mockRestore(); }
}, 15000);

it('upgrades one committed step at a time; kills inside steps keep the version monotonic and data intact', async () => {
  const path = fixture.path(); const seeded = await fixture.open(path);
  await seed(seeded); await createFolder(seeded, 10); await fixture.close(seeded);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try { asSchema33(db); } finally { db.close(); }
  const control = fixture.path();
  for (const suffix of ['', '-wal']) if (existsSync(path + suffix)) await copyFile(path + suffix, control + suffix);
  await fixture.close(await fixture.open(control));
  const versions = [version(path)];
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    for (const at of [36, 41, 47]) {
      await expect(fixture.open(path, { workerUrl: await killedInside(at) })).rejects.toMatchObject({ code: 'unavailable' });
      versions.push(version(path));
    }
  } finally { sink.mockRestore(); }
  expect(versions).toEqual([33, 35, 40, 46]);
  await fixture.close(await fixture.open(path));
  expect(version(path)).toBe(METADATA_SCHEMA_VERSION);
  expect(dump(path)).toEqual(dump(control));
}, 30000);
