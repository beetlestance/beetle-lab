import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from '../cleanup-receipts/fixtures.js';
import { diskRetention } from '../../src/journal/disk-retention/facts.js';
import { stats } from './fixtures.js';

const f = fixture();
const operation = () => ({ deadline: performance.now() + 10000 });

function retention(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return { counters: stats(db), admission: diskRetention(db) };
  } finally {
    db.close();
  }
}

it('stops counting a retained copy against the pool once its cleanup receipt commits', async () => {
  const e = await f.completed();
  await e.receipt.finalizeWithPorts(e.token, operation(), e.ports);
  await e.receipt.close();
  await e.removal.close();
  await e.owner.close();
  const { counters, admission } = retention(e.journalPath);
  // The hold row and its counters stay until settlement; admission no longer fits its bytes.
  expect(counters).toMatchObject({ held_count: 1 });
  expect(Number(counters.retained_output_bytes)).toBeGreaterThan(0);
  expect(admission).toMatchObject({ heldCount: 1, outputBytes: 0, stagingBytes: 0 });
});

it('keeps counting a retained copy whose cleanup has not committed a receipt', async () => {
  const e = await f.completed();
  await e.removal.close();
  await e.owner.close();
  const { counters, admission } = retention(e.journalPath);
  expect(admission.outputBytes).toBeGreaterThan(0);
  expect(admission.stagingBytes).toBe(Number(counters.retained_staging_bytes));
});
