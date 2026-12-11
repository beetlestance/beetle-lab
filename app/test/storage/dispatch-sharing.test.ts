import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Run } from '@beetle/contracts/api';
import type { DispatchKey } from '../../src/ports/dispatch.js';
import { targetKey } from '../../src/adapters/outbound/sqlite/dispatch-eligibility.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import type { ClaimsFixture } from './dispatch-claim-fixtures.js';
import { request, suiteCommand } from './suites-fixture.js';
import { runCommand, runRequest } from './runs-fixture.js';
import { requestId, scope, uuid } from './fixture.js';

let f: ClaimsFixture;
beforeEach(() => { f = claimsFixture(); });
afterEach(() => { f.db.close(); });

/** A parallel run of a new suite whose revision aims at `target`. */
function addAt(n: number, target: string): DispatchKey {
  f.store.execute({ kind: 'suite', command: suiteCommand({ kind: 'createSuite', id: uuid(200 + n),
    request: { scope, requestId: requestId(), name: `Target ${n}` } }) });
  const revision = request(); revision.config = { ...revision.config, target };
  f.store.execute({ kind: 'suite', command: suiteCommand({ kind: 'createSuiteRevision', savedAt: '2026-11-10T00:00:00.000Z',
    id: uuid(300 + n), suiteId: uuid(200 + n), request: revision }) });
  const run = f.store.execute({ kind: 'run', command: runCommand(uuid(300 + n), 400 + n, runRequest(uuid(300 + n))) }) as Run;
  const row = f.db.prepare('SELECT intent_digest FROM attempts WHERE id=?').get(run.activeAttemptId)!;
  return { runId: run.id, attempt: { attemptId: run.activeAttemptId, organizationId: scope.organizationId,
    workspaceId: scope.workspaceId, intentDigest: String(row.intent_digest), generation: 1 } };
}
const eligibility = (key: DispatchKey) =>
  f.claims.scan({ lane: 'queued', limit: 32 }).items.find((item) => item.key.runId === key.runId)?.eligibility;

it('compares targets by scheme, host and port', () => {
  expect(targetKey('http://API.example:80/v1')).toBe(targetKey('http://api.example/health'));
  expect(targetKey('https://api.example')).not.toBe(targetKey('http://api.example'));
  expect(targetKey('http://api.example:8080')).not.toBe(targetKey('http://api.example:8081'));
  expect(targetKey(null)).toBeNull();
});

it('never starts a parallel run beside a charged run against the same service', () => {
  const first = addAt(1, 'http://service.test:8080/a');
  const same = addAt(2, 'http://SERVICE.test:8080/b');
  const other = addAt(3, 'http://other.test:8080');
  expect(f.claims.claim(first)).toMatchObject({ kind: 'claimed' });
  expect(eligibility(same)).toEqual({ kind: 'blocked', reason: 'same_target' });
  expect(f.claims.claim(same)).toEqual({ kind: 'blocked', reason: 'same_target' });
  expect(f.claims.capacityReason(f.reads.get({ id: same.runId, scope }))).toBe('same_target');
  expect(eligibility(other)).toEqual({ kind: 'ready' });
});

it("holds a parallel run that would take its organisation's charged CPU above the cap", () => {
  const key = `organization:${uuid(1)}`;
  const row = f.db.prepare('SELECT value_json FROM settings WHERE scope_key=?').get(key)!;
  const overrides = { ...JSON.parse(String(row.value_json)), capacity: { cpuMillis: 1500 } };
  f.db.prepare('UPDATE settings SET value_json=? WHERE scope_key=?').run(JSON.stringify(overrides), key);
  const first = addAt(1, 'http://one.test');
  const second = addAt(2, 'http://two.test');
  // No history: each run is sized to min(organisation cap, per-run ceiling) = 1000 millicores.
  const budget = f.db.prepare('SELECT cpu_millis FROM execution_intents WHERE attempt_id=?').get(first.attempt.attemptId);
  expect(budget?.cpu_millis).toBe(1000);
  expect(f.claims.claim(first)).toMatchObject({ kind: 'claimed' });
  expect(eligibility(second)).toEqual({ kind: 'blocked', reason: 'organization_capacity' });
});
