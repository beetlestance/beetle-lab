import { expect, it } from 'vitest';
import { appendFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { journalFixture } from './fixtures.js';
import { CURRENT_JOURNAL_SCHEMA } from './legacy-fixtures.js';
import { asSchema20 } from '../runtime-association/legacy.js';
import { registeredDatabase } from './registered-db.js';

// Decision 041 under injected latency. tools/slow-storage/startup.sh runs this file with the
// LD_PRELOAD shim at 200 ms and 1 s per fsync (SLOWFS_MS) and records each start's duration;
// without the shim it is an ordinary fast test. Fixtures are built with the delay at 0, so only
// the measured start is slow.
const f = journalFixture();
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
    const line = { store: 'journal', start, fsyncDelayMs: Number(target), ms, delayedSyncs: (await syncs()) - before };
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

it('starts a fresh Journal: progress renews the 5 s startup bound', async () => {
  delay('0');
  const path = f.path();
  const journal = await measured('fresh', () => f.open(path));
  expect(await journal.journalAuthority()).toMatch(/^[0-9a-f-]{36}$/u);
  await f.close(journal);
  expect(version(path)).toBe(CURRENT_JOURNAL_SCHEMA);
}, 600_000);

it('upgrades a populated schema-20 Journal at startup, one committed step at a time', async () => {
  delay('0');
  const path = f.path();
  const seeded = await f.open(path);
  await seeded.immutableOffer(f.offer());
  await seeded.appendWrapper(f.wrapper());
  await seeded.durableCancel(f.key());
  await f.close(seeded);
  const db = registeredDatabase(path, { enableForeignKeyConstraints: true });
  try {
    asSchema20(db);
  } finally {
    db.close();
  }
  expect(version(path)).toBe(20);
  const journal = await measured('upgrade', () => f.open(path));
  expect((await journal.get(f.key())).cancelRequested).toBe(true);
  await f.close(journal);
  expect(version(path)).toBe(CURRENT_JOURNAL_SCHEMA);
}, 600_000);
