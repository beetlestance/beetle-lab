import { expect, it } from 'vitest';
import type { AgentEvent } from '@beetle/contracts';
import { prepareRunNoteCommand } from '../../src/application/runs/index.js';
import { readRunTimes } from '../../src/adapters/outbound/sqlite/run-annotations.js';
import { attemptTimes, projectRuns, runTimeRows } from '../../src/adapters/outbound/sqlite/run-projection.js';
import { history } from '../retention/selection-fixture.js';
import { corruptRow } from './corrupt-row-fixture.js';
import { eventFixture, request } from './events/fixtures.js';
import { digest, scope, uuid } from './fixture.js';
import { pin, runIds } from './run-pin-fixtures.js';
import events from '../../../contracts/fixtures/valid/events.json' with { type: 'json' };

function note(f: ReturnType<typeof history>, id: string, text: string, sequence: number) {
  const request = { scope, requestId: uuid(7400 + sequence), expectedNoteVersion: 0, note: text };
  f.store.execute({ kind: 'runNote', command: prepareRunNoteCommand({ kind: 'setRunNote', updatedAt: '2026-11-14T12:00:00.000Z', id, request }, digest) });
}
const outcome = (project: () => unknown) => {
  try {
    return { value: project() };
  } catch (error) {
    return { code: (error as { code?: string }).code };
  }
};

it('projects a batch exactly as single reads do, in the caller order, with notes and pins', () => {
  const f = history(4);
  try {
    const ids = runIds(f.db);
    note(f, ids[1]!, 'Synthetic note', 1);
    pin(f, 'pinRun', ids[2]!, uuid(7500));
    const order = [ids[3]!, ids[0]!, ids[2]!, ids[1]!];
    const batch = projectRuns(f.db, scope, order).map((project) => project());
    expect(batch).toEqual(order.map((id) => projectRuns(f.db, scope, [id])[0]!()));
    expect(batch.map((run) => run.id)).toEqual(order);
    expect(batch[2]).toMatchObject({ pinned: true });
    expect(batch[3]).toMatchObject({ note: 'Synthetic note', noteVersion: 1, pinned: false });
    expect(projectRuns(f.db, scope, [])).toEqual([]);
  } finally {
    f.db.close();
  }
});

it('fails only the damaged or missing id of a batch, with the single read code', () => {
  const f = history(3);
  try {
    const ids = runIds(f.db);
    note(f, ids[1]!, 'Synthetic note', 2);
    corruptRow(f.db, 'run_notes', 'UPDATE run_notes SET version=0');
    const missing = uuid(99999);
    const results = projectRuns(f.db, scope, [ids[0]!, ids[1]!, missing, ids[2]!]).map(outcome);
    expect(results.map((result) => result.code)).toEqual([undefined, 'unavailable', 'not_found', undefined]);
    const other = { ...scope, workspaceId: uuid(98) };
    expect(outcome(projectRuns(f.db, other, [ids[0]!])[0]!)).toEqual({ code: 'not_found' });
  } finally {
    f.db.close();
  }
});

it('reads runtime times for many attempts as the single read does, first four rows only', () => {
  const f = eventFixture();
  const kinds: AgentEvent['kind'][] = ['runtime.started', 'runtime.started', 'runtime.started', 'runtime.started', 'runtime.exited'];
  const value = request(f.binding, 0, kinds.length);
  value.batch.events = value.batch.events.map((event, index) => {
    const template = events.events.find((entry) => entry.kind === kinds[index])!;
    return { ...event, kind: kinds[index]!, phase: template.phase, payload: template.payload } as AgentEvent;
  });
  f.store.execute({ kind: 'eventIngest', request: value });
  const owner = { id: f.binding.key.runId, scope, activeAttemptId: f.binding.key.attempt.attemptId };
  const rows = runTimeRows(f.db, scope, [owner.activeAttemptId, uuid(9999)]);
  expect(rows.get(owner.activeAttemptId)).toHaveLength(4);
  expect(attemptTimes(rows, owner.activeAttemptId, owner.id)).toEqual(readRunTimes(f.db, owner));
  expect(attemptTimes(rows, owner.activeAttemptId, owner.id).finishedAt).toBeNull();
  expect(attemptTimes(rows, owner.activeAttemptId, uuid(9998))).toEqual({ startedAt: null, finishedAt: null });
  expect(runTimeRows(f.db, { ...scope, workspaceId: uuid(97) }, [owner.activeAttemptId]).size).toBe(0);
});
