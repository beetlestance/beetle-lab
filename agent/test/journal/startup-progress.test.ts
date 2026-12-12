import { expect, it, vi } from 'vitest';
import { copyFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openJournal } from '../../src/journal/index.js';
import { startupFailureMessage } from '../../src/bootstrap/failure.js';
import { AgentRuntimeError } from '../../src/bootstrap/index.js';
import { journalFixture } from './fixtures.js';
import { CURRENT_JOURNAL_SCHEMA } from './legacy-fixtures.js';
import { asSchema20 } from '../runtime-association/legacy.js';
import { registeredDatabase } from './registered-db.js';

const f = journalFixture();
let scripts = 0;
async function worker(body: string): Promise<URL> {
  const entry = join(dirname(fileURLToPath(f.workerUrl())), `startup-${++scripts}.mjs`);
  await writeFile(entry, `import {parentPort} from 'node:worker_threads';
    const wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);\n${body}`);
  return pathToFileURL(entry);
}
/** Real worker that dies like a killed process: between steps, or inside one before COMMIT. */
function killed(at: { progress: number } | { version: number }): Promise<URL> {
  return worker(`const post = parentPort.postMessage.bind(parentPort); let seen = 0;
    parentPort.postMessage = message => {
      if (message?.kind === 'progress' && ++seen === ${'progress' in at ? at.progress : -1}) process.exit(1);
      post(message);
    };
    const {DatabaseSync} = await import('node:sqlite'); const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      const value = exec.call(this, sql);
      if (/user_version=${'version' in at ? at.version : -1}(?![0-9])/u.test(sql)) process.exit(1);
      return value;
    };
    await import(${JSON.stringify(f.workerUrl().href)});`);
}
function version(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Number(db.prepare('PRAGMA user_version').get()?.user_version); } finally { db.close(); }
}
/** Every schema object and every row, in a stable order. */
function dump(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const schema = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex%' ORDER BY type,name").all();
    const tables = schema.filter(row => row.type === 'table').map(row => String(row.name));
    return { schema, rows: tables.map(table => ({ table,
      rows: db.prepare(`SELECT * FROM "${table}"`).all().map(row => JSON.stringify(row)).sort() })) };
  } finally { db.close(); }
}
async function legacy20(): Promise<string> {
  const path = f.path(); const journal = await f.open(path);
  await journal.immutableOffer(f.offer()); await journal.appendWrapper(f.wrapper()); await journal.durableCancel(f.key());
  await f.close(journal);
  const db = registeredDatabase(path, { enableForeignKeyConstraints: true });
  try { asSchema20(db); } finally { db.close(); }
  expect(version(path)).toBe(20);
  return path;
}

it('renews the startup deadline on each progress message, past five seconds in total', async () => {
  const workerUrl = await worker(`for (let step = 0; step < 4; step++) { parentPort.postMessage({kind:'progress'}); wait(1800); }
    parentPort.on('message', () => {}); parentPort.postMessage({kind:'ready'});`);
  const started = performance.now();
  const journal = await openJournal({ path: f.path(), workerUrl });
  expect(performance.now() - started).toBeGreaterThan(5000);
  await journal.abort();
}, 15000);

it('fails startup five seconds after the last progress and names slow or stalled storage', async () => {
  const workerUrl = await worker(`parentPort.postMessage({kind:'progress'}); wait(2500);
    parentPort.postMessage({kind:'progress'}); parentPort.on('message', () => {});`);
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const started = performance.now();
    const error = await openJournal({ path: f.path(), workerUrl }).catch((value: unknown) => value);
    expect(performance.now() - started).toBeGreaterThanOrEqual(7500);
    expect(error).toMatchObject({ code: 'unavailable', message: 'Journal unavailable', cause: { code: 'startup_timeout' } });
    expect(JSON.parse(String(sink.mock.calls[0]?.[0]))).toMatchObject({ component: 'journal', reason: 'startup_timeout' });
    const message = startupFailureMessage(new AgentRuntimeError('startup', { cause: error }));
    expect(message).toContain('slow or stalled');
    expect(message).not.toContain('configuration');
  } finally { sink.mockRestore(); }
}, 15000);

it('still fails a worker that sends nothing, and keeps the configuration message for other failures', async () => {
  const workerUrl = await worker(`parentPort.on('message', () => {});`);
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const error = await openJournal({ path: f.path(), workerUrl }).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: 'unavailable', cause: { code: 'startup_timeout' } });
    expect(JSON.parse(String(sink.mock.calls[0]?.[0]))).toMatchObject({ reason: 'startup_timeout', pending: 0 });
  } finally { sink.mockRestore(); }
  expect(startupFailureMessage(new AgentRuntimeError('startup'))).toContain('Check private installation configuration');
}, 10000);

it('treats progress after ready as a protocol failure', async () => {
  const workerUrl = await worker(`parentPort.on('message', () => {}); parentPort.postMessage({kind:'ready'});
    parentPort.postMessage({kind:'progress'});`);
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const journal = await openJournal({ path: f.path(), workerUrl });
    await vi.waitFor(() => expect(journal.storageStatus()).toBe('unavailable'));
    await journal.abort();
  } finally { sink.mockRestore(); }
});

it('upgrades one committed step at a time; kills between and inside steps keep the version monotonic and data intact', async () => {
  const path = await legacy20(); const control = f.path();
  for (const suffix of ['', '-wal']) if (existsSync(path + suffix)) await copyFile(path + suffix, control + suffix);
  await f.close(await f.open(control));
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const versions = [version(path)];
  try {
    // Progresses 1 to 3 follow the open, the lock and the WAL switch; progress n > 3
    // follows the (n - 3)th step committed by this start.
    for (const at of [{ progress: 5 }, { version: 25 }, { progress: 6 }, { version: 31 }]) {
      await expect(openJournal({ path, workerUrl: await killed(at) })).rejects.toMatchObject({ code: 'unavailable' });
      versions.push(version(path));
    }
  } finally { sink.mockRestore(); }
  expect(versions).toEqual([20, 22, 24, 27, 30]);
  const journal = await f.open(path);
  expect((await journal.get(f.key())).cancelRequested).toBe(true);
  expect((await journal.readEvents(f.key(), 0)).events).toHaveLength(1);
  await f.close(journal);
  expect(version(path)).toBe(CURRENT_JOURNAL_SCHEMA);
  expect(dump(path)).toEqual(dump(control));
}, 30000);

it('creates a fresh Journal with its authority in the first step, so an interrupted creation is never legacy', async () => {
  const path = f.path(); const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    await expect(openJournal({ path, workerUrl: await killed({ version: 12 }) })).rejects.toMatchObject({ code: 'unavailable' });
  } finally { sink.mockRestore(); }
  expect(version(path)).toBe(11);
  const journal = await f.open(path);
  expect(await journal.journalAuthority()).toMatch(/^[0-9a-f-]{36}$/u);
  await f.close(journal);
  expect(version(path)).toBe(CURRENT_JOURNAL_SCHEMA);
});
