import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Offer } from '@beetle/contracts';
import type { CreateRunRequest, Run, WorkspaceScope } from '@beetle/contracts/api';
import { prepareRetryRunCommand } from '../../src/application/runs/index.js';
import { claimsFixture } from './dispatch-claim-fixtures.js';
import type { ClaimsFixture } from './dispatch-claim-fixtures.js';
import { digest, observation, requestId, scope, settingsCommand, settingsFixture, uuid } from './fixture.js';
import { Store } from '../../src/adapters/outbound/sqlite/store.js';
import { cancel } from './run-cancellation-fixtures.js';
import { prepareNamespaceDeletion } from '../../src/application/namespace-deletion/index.js';
import { runCommand, runRequest } from './runs-fixture.js';

let f: ClaimsFixture;
beforeEach(() => { f = claimsFixture(); });
afterEach(() => { f.db.close(); });

function retryCommand(retryOf = uuid(70), id = 80, request = { scope: scope as WorkspaceScope, requestId: requestId() }) {
  return prepareRetryRunCommand({ kind: 'retryRun', id: uuid(id), attemptId: uuid(id + 100),
    requestedAt: '2026-11-12T00:00:00.000Z', retryOf, request }, digest);
}
function retry(command = retryCommand()): Run {
  return f.store.execute({ kind: 'run', command }) as Run;
}
function finish(state: 'finished' | 'errored' | 'cancelled' = 'errored', runId = uuid(70)): void {
  f.db.prepare('UPDATE runs SET state=?,outcome=?,validation_status=?,reason=?,cancellation_requested=?,version=5 WHERE id=?')
    .run(state, state === 'finished' ? 'passed' : 'inconclusive', state === 'finished' ? 'passed' : 'pending',
      state === 'finished' ? null : state === 'cancelled' ? 'cancelled' : 'engine_crash', Number(state === 'cancelled'), runId);
}
function rows(): unknown[] {
  return ['runs', 'attempts', 'dispatch_outbox', 'execution_intents', 'receipts']
    .map(table => f.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
}
function offer(attemptId: string): Offer {
  return JSON.parse(String(f.db.prepare('SELECT offer_json FROM attempts WHERE id=?').get(attemptId)!.offer_json)) as Offer;
}

it.each(['finished', 'errored', 'cancelled'] as const)('retries a %s run as a new queued Run with its recorded inputs', state => {
  f.add(); finish(state);
  const source = f.reads.get({ scope, id: uuid(70) });
  const sourceRow = f.db.prepare('SELECT * FROM runs WHERE id=?').get(uuid(70));
  const sourceAttempts = f.db.prepare('SELECT * FROM attempts WHERE run_id=?').all(uuid(70));
  const run = retry();
  expect(run).toMatchObject({ id: uuid(80), activeAttemptId: uuid(180), retryOf: uuid(70), version: 1, state: 'queued',
    outcome: 'pending', validationStatus: 'pending', cancellationRequested: false, reason: null,
    requestedAt: '2026-11-12T00:00:00.000Z', note: null, noteVersion: 0, pinned: false });
  for (const key of ['scope', 'suiteId', 'revisionId', 'revisionDigest', 'engine', 'budget', 'executionPolicy', 'settingsVersions'] as const)
    expect(run[key]).toEqual(source[key]);
  expect(f.reads.get({ scope, id: run.id })).toEqual(run);
  expect(source.retryOf).toBeNull();
  expect(f.db.prepare('SELECT * FROM runs WHERE id=?').get(uuid(70))).toEqual(sourceRow);
  expect(f.db.prepare('SELECT * FROM attempts WHERE run_id=?').all(uuid(70))).toEqual(sourceAttempts);
  const original = offer(source.activeAttemptId); const copy = offer(run.activeAttemptId);
  expect(copy).toMatchObject({ attemptId: uuid(180), budget: original.budget, executionPolicy: original.executionPolicy,
    config: original.config, inputs: original.inputs, engine: original.engine, installedIdentity: original.installedIdentity });
  expect(copy.intentDigest).not.toBe(original.intentDigest);
  expect(f.db.prepare('SELECT attempt_id FROM dispatch_outbox WHERE attempt_id=?').get(uuid(180))).toBeDefined();
  expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});

it('copies the recorded budget and settings snapshot, not the current defaults', () => {
  f.add(); finish();
  const source = f.reads.get({ scope, id: uuid(70) });
  const organization = { kind: 'organization' as const, organizationId: uuid(1) };
  const settings = f.store.execute({ kind: 'getSettings', scope: organization }) as { id: string; version: number };
  const timeoutMs = Math.floor(source.budget.timeoutMs / 2);
  expect(timeoutMs).toBeGreaterThan(0);
  f.store.execute({ kind: 'settings', command: settingsCommand(settings.id, { scope: organization, schemaVersion: 2,
    requestId: requestId(), expectedVersion: settings.version, patch: { runDefaults: { budget: { timeoutMs } } } }) });
  const run = retry();
  expect(run.budget).toEqual(source.budget);
  expect(run.settingsVersions).toEqual(source.settingsVersions);
  const fresh: CreateRunRequest = runRequest(uuid(60));
  delete fresh.budget;
  expect(f.store.execute({ kind: 'run', command: runCommand(uuid(60), 90, fresh) }) as Run)
    .toMatchObject({ budget: { timeoutMs }, settingsVersions: { organization: source.settingsVersions.organization + 1 } });
});

it('replays the first reply for the same request and refuses a changed body under its ID', () => {
  f.add(); finish();
  const command = retryCommand();
  const first = retry(command);
  const before = rows();
  const replay = prepareRetryRunCommand({ kind: 'retryRun', id: uuid(81), attemptId: uuid(181),
    requestedAt: '2026-11-13T00:00:00.000Z', retryOf: uuid(70), request: command.request }, digest);
  expect(retry(replay)).toEqual(first);
  expect(rows()).toEqual(before);
  f.add(71); finish('finished', uuid(71));
  expect(() => retry(retryCommand(uuid(71), 82, command.request))).toThrow(expect.objectContaining({ code: 'conflict' }));
  expect(() => f.store.execute({ kind: 'run', command: runCommand(uuid(60), 83, { ...runCommand(uuid(60)).request,
    requestId: command.request.requestId }) })).toThrow(expect.objectContaining({ code: 'conflict' }));
});

it('retries a terminal retry as a Run that names its own source', () => {
  f.add(); finish();
  const first = retry();
  expect(() => retry(retryCommand(first.id, 84))).toThrow(expect.objectContaining({ code: 'run_active' }));
  finish('errored', first.id);
  expect(retry(retryCommand(first.id, 85))).toMatchObject({ id: uuid(85), retryOf: first.id, revisionId: first.revisionId });
});

it.each(['queued', 'dispatching', 'active', 'finalizing'] as const)('refuses a %s source with run_active and writes nothing', state => {
  f.add();
  if (state !== 'queued') f.db.prepare('UPDATE runs SET state=? WHERE id=?').run(state, uuid(70));
  const before = rows();
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'run_active' }));
  expect(rows()).toEqual(before);
});

it('refuses missing, foreign and retired sources with not_found', () => {
  f.add(); finish(); f.addOther(); finish('errored', uuid(72));
  const before = rows();
  expect(() => retry(retryCommand(uuid(999)))).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(() => retry(retryCommand(uuid(72)))).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(rows()).toEqual(before);
  f.store.execute({ kind: 'deleteNamespace', command: prepareNamespaceDeletion({ kind: 'workspace', id: uuid(2), request: {
    scope: { kind: 'organization', organizationId: uuid(1) }, requestId: requestId(), expectedVersion: 1 } }, digest) });
  const retired = rows();
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'not_found' }));
  expect(rows()).toEqual(retired);
});

it('refuses a source admitted for removal with cleanup_in_progress', () => {
  f.add(); cancel(f);
  const run = f.reads.get({ scope, id: uuid(70) });
  expect(run).toMatchObject({ state: 'cancelled' });
  f.db.prepare(`INSERT INTO output_deletion_intents(id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,
    deletion_version,version,kind,requested_at,retained_payload_bytes,metadata_bytes,file_count,pending_files)
    VALUES(?,?,?,?,?,?,?,1,1,'unsent',?,0,0,0,0)`).run(uuid(7202), run.id, run.activeAttemptId, scope.organizationId,
    scope.workspaceId, uuid(7203), run.version, '2026-11-11T00:00:00.000Z');
  const before = rows();
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'cleanup_in_progress' }));
  expect(rows()).toEqual(before);
});

it('refuses when the installation can no longer run the recorded inputs', () => {
  f.add(); finish();
  const source = f.reads.get({ scope, id: uuid(70) });
  const before = rows();
  f.policy(values => { values.perRunCeilings.timeoutMs = source.budget.timeoutMs - 1;
    values.runDefaults.budget.timeoutMs = Math.min(values.runDefaults.budget.timeoutMs, source.budget.timeoutMs - 1); });
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'capacity_unavailable' }));
  expect(rows()).toEqual(before);
});

it('refuses a source whose recorded revision no longer matches the stored revision', () => {
  f.add(); finish();
  const before = rows();
  // Emulates a corrupt row: the trigger keeps a real intent immutable.
  f.db.exec('DROP TRIGGER runs_identity_immutable');
  f.db.prepare('UPDATE runs SET snapshot_json=json_set(snapshot_json,\'$.revisionDigest\',?) WHERE id=?').run('d'.repeat(64), uuid(70));
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'unavailable' }));
  expect(rows().slice(1)).toEqual(before.slice(1));
});

it('refuses a profile the installed policy no longer supports, and one no longer installed', () => {
  f.add(); finish();
  const before = rows();
  f.policy(values => { values.supportedProfiles = ['other']; values.runDefaults.engineProfile = 'other'; });
  expect(() => retry()).toThrow(expect.objectContaining({ code: 'invalid_value' }));
  expect(rows()).toEqual(before);
  f.policy(values => { values.supportedProfiles = ['standard']; values.runDefaults.engineProfile = 'standard'; });
  const fixture = settingsFixture();
  const empty = new Store(f.db, { installation: fixture.chain.installation, runtime: observation(fixture.runtime),
    runs: { profiles: [], pendingLimit: 4096 } });
  expect(() => empty.execute({ kind: 'run', command: retryCommand() })).toThrow(expect.objectContaining({ code: 'capacity_unavailable' }));
  expect(rows()).toEqual(before);
});
