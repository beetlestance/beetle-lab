import { expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { configuration, observation, reserved } from '../admission/fixtures.js';
import { sourceFixture } from '../integration/source-fixture.js';
import { diskRetention } from '../../src/journal/disk-retention/facts.js';
import { stats } from './fixtures.js';

const f = sourceFixture();
const MIB = 1_048_576;
const LATE_HISTORY = 2_097_152 + 256;

it('fits retained output of a delivered source at its sealed bytes, not its original budget', async () => {
  const pool = 6.5 * MIB; const prepared = await f.prepare(4 * MIB, pool); const { journal } = prepared;
  const verified = (await journal.readOutputSource(prepared.key))!.manifest.verifiedBytes;
  const at = 100_000 + 10;
  const config = configuration(); config.pool.outputBytes = pool; config.perRun.outputBytes = pool;
  const observed = observation(at); observed.capacity.outputBytes = pool;
  await journal.admission({ kind: 'configure', configuration: config });
  await journal.admission({ kind: 'observe', observation: observed });
  // 4 MiB retained + 3 MiB would not fit 6.5 MiB; the sealed source plus late history does.
  const next = f.job(3); next.budget.outputBytes = 3 * MIB;
  await f.enqueue(journal, next, at);
  reserved(await f.admit(journal, next, at, 2));
  await f.close(journal);
  const db = new DatabaseSync(prepared.path, { readOnly: true });
  try {
    expect(stats(db)).toMatchObject({ retained_output_bytes: 4 * MIB });
    expect(diskRetention(db).outputBytes).toBe(verified + LATE_HISTORY);
  } finally { db.close(); }
});
