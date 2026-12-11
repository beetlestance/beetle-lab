import { expect, it } from 'vitest';
import { RunArtifacts } from '../../src/adapters/outbound/sqlite/run-artifacts/index.js';
import { observed } from '../output-absence/stopped-history-fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';
import { finalizationFixture } from './fixture.js';

/** A crashed source run that retained its sampled stopped history with the finalization receipt. */
function retained() {
  const f = finalizationFixture({
    result: (value) => ({
      ...value,
      completeness: 'missing',
      outcome: 'inconclusive',
      execution: { status: 'error', reason: 'engine_crash', exitCode: null, stoppedAt: '2026-01-01T00:00:00Z' },
      requiredAssertions: { required: 2, passed: 0, failed: 0, unknown: 2 },
      thresholds: [],
    }),
  });
  f.adopt();
  f.release({ exitEvidence: { exitCode: 137, oomKilled: true, observedAt: '2026-01-01T00:01:00Z' } });
  f.ingest();
  f.confirm();
  const stoppedHistory = { finalAgentSeq: f.envelope.closure.finalAgentSeq, observation: observed(f) };
  f.finalizations.execute({ kind: 'outputFinalize', request: { ...f.command(), stoppedHistory } });
  return f;
}

it.each([
  ['unparseable samples', 'canonical_json', '{"scope":'],
  ['mismatched digest', 'digest', 'f'.repeat(64)],
  ['negative size', 'bytes', -1],
  ['another source', 'source_digest', 'e'.repeat(64)],
])('refuses retained source stopped history with %s on read', (_name, column, value) => {
  const f = retained();
  corruptRow(
    f.db,
    'execution_source_stopped_history',
    `UPDATE execution_source_stopped_history SET ${column}=?`,
    value,
  );
  const { organizationId, workspaceId, attemptId } = f.binding.key.attempt;
  const key = {
    id: f.binding.key.runId,
    scope: { kind: 'workspace' as const, organizationId, workspaceId },
    attemptId,
  };
  expect(() => new RunArtifacts(f.db, f.reads).execute({ kind: 'getRunStoppedHistory', key })).toThrow(
    expect.objectContaining({ code: 'unavailable' }),
  );
});
