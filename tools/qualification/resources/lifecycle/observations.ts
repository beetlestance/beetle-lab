import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Run, ApiClient, RunEventPage } from '@beetle/contracts/api';
import type { Fixture } from '../../native-application/compose/fixture.js';
import { record, counter } from '../values.js';
export function params(run: Run) {
  return { organizationId: run.scope.organizationId, workspaceId: run.scope.workspaceId, runId: run.id };
}
export function counts(f: Fixture) {
  const id = f.compose('ps', '-q', 'synthetic-target');
  assert.match(id, /^[a-f0-9]{64}$/);
  const program =
    "fetch('http://127.0.0.1:8080/counts',{signal:AbortSignal.timeout(2000)}).then(r=>r.text()).then(s=>{if(s.length>256)process.exit(3);console.log(s)}).catch(()=>process.exit(2));";
  const row = record(f.docker.json<unknown>(['exec', id, 'node', '-e', program]));
  return { ready: counter(row.ready), work: counter(row.work), unexpected: counter(row.unexpected) };
}
function originalId(f: Fixture, run: Run, installation: string) {
  const ids = f.docker
    .run([
      'ps',
      '-aq',
      '--no-trunc',
      '--filter',
      `label=dev.beetle.installation=${installation}`,
      '--filter',
      `label=dev.beetle.attempt=${run.activeAttemptId}`,
    ])
    .split('\n')
    .filter(Boolean);
  assert(ids.length <= 1);
  const id = ids[0];
  if (id !== undefined) assert.match(id, /^[a-f0-9]{64}$/);
  return id;
}
function inspectedRuntime(f: Fixture, run: Run, installation: string, id: string) {
  const rows = f.docker.json<unknown[]>(['inspect', id]);
  assert.equal(rows.length, 1);
  const row = record(rows[0]);
  assert.equal(row.Id, id);
  assert.equal(row.Image, f.imageIds.engine);
  const labels = record(record(row.Config).Labels);
  assert.equal(labels['dev.beetle.generation'], '1');
  assert.equal(labels['dev.beetle.attempt'], run.activeAttemptId);
  assert.equal(labels['dev.beetle.installation'], installation);
  // Decision 036 computes the caps at intake and stores them on the run; hold Docker to those.
  const controls = record(row.HostConfig);
  assert.equal(controls.Memory, run.budget.memoryBytes);
  assert.equal(controls.NanoCpus, run.budget.cpuMillis * 1_000_000);
  assert.equal(controls.PidsLimit, run.budget.pids);
  return { id, state: record(row.State) };
}
export function runtime(f: Fixture, run: Run, installation: string) {
  const id = originalId(f, run, installation);
  assert(id);
  return inspectedRuntime(f, run, installation, id);
}
/**
 * A settled original, if it is still there: decision 039's reaper removes a released engine
 * container within about a minute, so absence after a verified settlement is null, not a fault.
 * Callers rely on the run's verified API facts when it has gone.
 */
export function settledRuntime(f: Fixture, run: Run, installation: string) {
  const id = originalId(f, run, installation);
  if (id === undefined) return null;
  let captured: ReturnType<typeof inspectedRuntime>;
  try {
    captured = inspectedRuntime(f, run, installation, id);
  } catch (error) {
    if (originalId(f, run, installation) === undefined) return null;
    throw error;
  }
  assert.equal(captured.state.Running, false);
  assert.equal(captured.state.OOMKilled, false);
  return captured;
}
/** The original as inspected now, or null once it is gone (decision 039 reaps it after settlement). */
export function presentRuntime(f: Fixture, run: Run, installation: string) {
  const id = originalId(f, run, installation);
  return id === undefined ? null : inspectedRuntime(f, run, installation, id);
}
/** API active can precede native creation/start. Absence never establishes observation. */
export function runningRuntime(f: Fixture, run: Run, installation: string) {
  const id = originalId(f, run, installation);
  if (id === undefined) return null;
  const captured = inspectedRuntime(f, run, installation, id);
  return captured.state.Running === true ? captured : null;
}
export function stopForCustody(f: Fixture) {
  f.compose('stop', 'backend');
  const id = f.compose('ps', '--all', '-q', 'backend');
  assert.match(id, /^[a-f0-9]{64}$/);
  const rows = f.docker.json<unknown[]>(['inspect', id]);
  assert.equal(rows.length, 1);
  const backend = record(rows[0]);
  assert.equal(backend.Image, f.imageIds.backend);
  assert.equal(record(backend.State).Running, false);
  assert.equal(record(record(backend.Config).Labels)['com.docker.compose.project'], f.project);
}
/**
 * The backend's ledger rows (`rows` of execution_records, `allocations`) read elsewhere: plan
 * P7's PostgreSQL metadata (external-postgres/metadata.ts).
 */
export type BackendLedgerRows = (attemptId: string) => unknown;
function sqliteLedger(f: Fixture, run: Run, installation: string): unknown {
  const program =
    "const fs=require('node:fs'),crypto=require('node:crypto');const path=process.argv[1];if(fs.statSync(path).size>16777216)process.exit(3);const hash=()=>crypto.createHash('sha256').update(fs.readFileSync(path)).digest('hex');const before=hash();const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true,timeout:1000});try{db.exec('PRAGMA query_only=ON;PRAGMA busy_timeout=1000');const rows=db.prepare('SELECT execution_charged,event_pending,snapshot_json FROM execution_records WHERE attempt_id=? LIMIT 2').all(process.argv[2]);const allocations=db.prepare('SELECT charged_bytes FROM attempt_output_allocations WHERE attempt_id=? LIMIT 2').all(process.argv[2]);const text=JSON.stringify({rows,allocations});if(text.length>524288)process.exit(3);console.log(text)}finally{db.close();if(hash()!==before)process.exit(4)}";
  return f.docker.json<unknown>([
    'run',
    '--rm',
    '--pull',
    'never',
    '--name',
    `${f.project}-ledger-${run.id}`,
    '--label',
    `dev.beetle.installation=${installation}`,
    '--network',
    'none',
    '--read-only',
    '--user',
    '1000:1000',
    '--cpus',
    '1',
    '--memory',
    '256m',
    '--pids-limit',
    '64',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--mount',
    `type=bind,source=${join(f.home, 'data/backend')},target=${join(f.home, 'data/backend')}`,
    '--entrypoint',
    'node',
    f.images.backend!,
    '-e',
    program,
    join(f.home, 'data/backend/metadata.sqlite'),
    run.activeAttemptId,
  ]);
}
export function ledger(f: Fixture, run: Run, installation: string, backendRows?: BackendLedgerRows) {
  const row = record(backendRows ? backendRows(run.activeAttemptId) : sqliteLedger(f, run, installation));
  assert(Array.isArray(row.rows) && row.rows.length === 1);
  assert(Array.isArray(row.allocations) && row.allocations.length === 1);
  const execution = record(row.rows[0]);
  assert.equal(execution.execution_charged, 0);
  assert.equal(execution.event_pending, 0);
  assert(typeof execution.snapshot_json === 'string' && Buffer.byteLength(execution.snapshot_json) <= 73728);
  const snapshot = record(JSON.parse(execution.snapshot_json));
  assert.equal(snapshot.state, 'exited');
  assert.deepEqual(snapshot.admission, { state: 'released', disposition: 'settled' });
  const chargedBytes = counter(record(row.allocations[0]).charged_bytes);
  assert(chargedBytes > 0);
  return { executionReleased: true, originalAllocationChargedBytes: chargedBytes, exit: snapshot.exitEvidence };
}
function refusal(result: {
  ok: false;
  error: { kind: string; status?: number; protocol?: { code?: unknown } };
}): string {
  const code = result.error.protocol?.code;
  return `${result.error.kind}/${result.error.status ?? 0}/${typeof code === 'string' ? code : 'none'}`;
}
type ResourceSummary = Extract<RunEventPage['items'][number], { kind: 'resource.summary' }>['payload'];
async function summaryPage(api: ApiClient, run: Run) {
  const result = await api.listRunEvents({ params: params(run), query: { limit: 100 } });
  assert(result.ok, result.ok ? undefined : `Run events refused: ${refusal(result)}`);
  const page = result.value;
  assert.equal(page.generation, 1);
  assert.equal(page.blockedReason, null);
  assert.equal(page.nextCursor, null);
  return page.items.filter((event) => event.kind === 'resource.summary').map((event) => event.payload);
}
/** A terminal Run never implies event durability (run-delivery contract), so wait boundedly. */
export async function summaries(
  api: ApiClient,
  run: Run,
  captured?: (rows: ResourceSummary[]) => void,
  wait = { timeoutMs: 30000, intervalMs: 250 },
) {
  const deadline = performance.now() + wait.timeoutMs;
  let rows = await summaryPage(api, run);
  for (let n = 0; rows.length === 0 && n < 240 && performance.now() < deadline; n++) {
    await new Promise((resolve) => setTimeout(resolve, wait.intervalMs));
    rows = await summaryPage(api, run);
  }
  captured?.(rows);
  assert(rows.length > 0, 'No resource summary was delivered for the settled run');
  assert(
    rows.some(
      (row) => row.samples > 0 && row.cpuMillis !== null && row.peakMemoryBytes !== null && row.peakPids !== null,
    ),
  );
  for (const row of rows) {
    assert.equal(row.source, 'docker-stats');
    assert.equal(row.scope, 'container');
    assert.equal(row.outputBytes, null);
    if (row.peakMemoryBytes !== null) assert(row.peakMemoryBytes <= run.budget.memoryBytes);
    if (row.peakPids !== null) assert(row.peakPids <= run.budget.pids);
    assert(row.enforcedControls.every((control) => ['cpu', 'memory', 'pids'].includes(control)));
  }
  return rows;
}
