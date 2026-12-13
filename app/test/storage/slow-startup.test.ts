import { expect, it } from 'vitest';
import { appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { METADATA_SCHEMA_VERSION } from '../../src/adapters/outbound/sqlite/schema.js';
import { asSchema33 } from './legacy030.js';
import { storageFixture, seed, createFolder } from './fixture.js';

// Decision 041 under injected latency. tools/slow-storage/startup.sh runs this file with the
// LD_PRELOAD shim at 200 ms and 1 s per fsync (SLOWFS_MS) and records each start's duration;
// without the shim it is an ordinary fast test. Fixtures are built with the delay at 0, so only
// the measured start is slow. Like the backend (bootstrap/configuration.ts), the measured open has
// no runtime observation: the fixture's 5 s observation would expire inside a slow start.
const fixture = storageFixture();
const target = process.env.SLOWFS_MS ?? '0';
const delay = (ms: string) => {
  process.env.SLOWFS_MS = ms;
};
async function syncs(): Promise<number> {
  const log = process.env.SLOWFS_LOG;
  return log && existsSync(log) ? (await readFile(log, 'utf8')).split('\n').filter(Boolean).length : 0;
}
async function measured<T>(start: string, open: () => Promise<T>): Promise<T> {
  const before = await syncs();
  delay(target);
  const started = performance.now();
  try {
    const value = await open();
    const ms = Math.round(performance.now() - started);
    delay('0');
    const line = { store: 'metadata', start, fsyncDelayMs: Number(target), ms, delayedSyncs: (await syncs()) - before };
    if (process.env.SLOWFS_STARTUP_OUT) await appendFile(process.env.SLOWFS_STARTUP_OUT, JSON.stringify(line) + '\n');
    return value;
  } finally {
    delay('0');
  }
}
function version(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  } finally {
    db.close();
  }
}

it('starts a fresh metadata database: progress renews the 5 s startup bound', async () => {
  delay('0');
  const path = fixture.path();
  const metadata = await measured('fresh', () => fixture.open(path, { runtime: null }));
  await seed(metadata);
  await fixture.close(metadata);
  expect(version(path)).toBe(METADATA_SCHEMA_VERSION);
}, 600_000);

it('upgrades a populated schema-33 store at startup, one committed step at a time', async () => {
  delay('0');
  const path = fixture.path();
  const seeded = await fixture.open(path);
  await seed(seeded);
  await createFolder(seeded, 10);
  await fixture.close(seeded);
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    asSchema33(db);
  } finally {
    db.close();
  }
  expect(version(path)).toBe(33);
  const metadata = await measured('upgrade', () => fixture.open(path, { runtime: null }));
  await fixture.close(metadata);
  expect(version(path)).toBe(METADATA_SCHEMA_VERSION);
}, 600_000);
