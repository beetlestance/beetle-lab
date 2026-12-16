import { expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import type { Run } from '@beetle/contracts/api';
import type { RunKey } from '../../src/ports/runs.js';
import { directFactReads, inspectRetentionFact } from '../../src/adapters/outbound/sqlite/retention-selection/facts.js';
import type { Header } from '../../src/adapters/outbound/sqlite/retention-selection/facts.js';
import { windowFactReads } from '../../src/adapters/outbound/sqlite/retention-selection/window-reads.js';
import { previewHeaders } from '../../src/adapters/outbound/sqlite/retention-selection/rows.js';
import { history, scope, uuid } from './selection-fixture.js';
import { pin, runIds } from '../storage/run-pin-fixtures.js';
import { ready } from '../output-deletion/fixture.js';
import { absenceFixture } from '../output-absence/fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';

type Reads = { get(key: RunKey): Run };
function outcome(work: () => unknown) {
  try {
    return { value: work() };
  } catch (error) {
    return { error: (error as { code?: string }).code ?? String(error) };
  }
}
/** Each header's fact read set-based for the whole window must equal its one-run read. */
function expectParity(db: DatabaseSync, runs: Reads, headers: readonly Header[]) {
  const direct = headers.map((header) =>
    outcome(() => inspectRetentionFact(db, scope, header, uuid(777), directFactReads(db, runs, scope))),
  );
  const reads = windowFactReads(db, runs, scope, headers);
  const window = headers.map((header) => outcome(() => inspectRetentionFact(db, scope, header, uuid(777), reads)));
  expect(window).toEqual(direct);
  return direct;
}
function headerOf(run: Run): Header {
  return { id: run.id, requested_at: run.requestedAt, version: run.version, state: run.state, outcome: run.outcome };
}

it('matches one-run reads across pinned, stale and missing Runs of one window', () => {
  const f = history(5);
  try {
    const [oldest] = runIds(f.db);
    pin(f, 'pinRun', oldest!, uuid(9000));
    const headers = previewHeaders(f.db, scope, 100, null) as Header[];
    const stale = { ...headers[1]!, version: headers[1]!.version + 1 };
    const missing = { ...headers[1]!, id: uuid(9999) };
    const facts = expectParity(f.db, f.reads, [...headers, stale, missing]);
    const protections = facts.map((fact) => (fact.value as { protection: string }).protection);
    expect(protections).toContain('pinned');
    expect(protections.filter((value) => value === 'unknown')).toHaveLength(2);
  } finally {
    f.db.close();
  }
});

/** These fixtures close their own databases after each test. */
it('matches one-run reads for a finished source Run, intact and with damaged custody rows', () => {
  for (const damage of [
    null,
    ['execution_output_slots', "UPDATE execution_output_slots SET slot_json='{}' WHERE ordinal=1"],
    ['event_cursors', 'UPDATE event_cursors SET retained_bytes=retained_bytes+1'],
    [
      'execution_output_payloads',
      "UPDATE execution_output_payloads SET canonical_json=canonical_json||' ' WHERE kind='manifest'",
    ],
    ['execution_output_slots', 'DELETE FROM execution_output_slots WHERE ordinal=2'],
  ] as const) {
    const f = ready(3);
    const header = headerOf(f.reads.get({ scope, id: f.key.runId }));
    if (damage) corruptRow(f.db, damage[0], damage[1]);
    const [fact] = expectParity(f.db, f.reads, [header, header]);
    expect((fact!.value as { protection: string }).protection).toBe(damage ? 'unknown' : 'none');
  }
});

it('matches one-run reads for a settled absence Run, intact and with a damaged proof', () => {
  for (const damage of [
    null,
    ['execution_output_absences', "UPDATE execution_output_absences SET proof_json='{}'"],
  ] as const) {
    const f = absenceFixture();
    f.ready();
    f.finalize();
    const header = headerOf(f.reads.get({ scope, id: f.key.runId }));
    if (damage) corruptRow(f.db, damage[0], damage[1]);
    const [fact] = expectParity(f.db, f.reads, [header]);
    expect((fact!.value as { protection: string }).protection).toBe(damage ? 'unknown' : 'none');
  }
});
