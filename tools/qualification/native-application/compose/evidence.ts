import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import type { Fixture } from './fixture.js';
import { removeDataVolume } from './fixture.js';
import { request } from '../../../../agent/test/container/docker.js';
import { validate } from '@beetle/contracts';
import { recentExchanges } from './public.js';
const stateProgram =
  "const f=require('node:fs'),c=require('node:crypto');const s=f.readFileSync('/proc/1/status','utf8');const token=f.readFileSync(process.argv[1]);if(token.length>128)process.exit(3);console.log(JSON.stringify({uid:/^Uid:\\s+(.+)$/m.exec(s)[1].trim().split(/\\s+/).map(Number),gid:/^Gid:\\s+(.+)$/m.exec(s)[1].trim().split(/\\s+/).map(Number),caps:/^CapEff:\\s+([a-f0-9]+)$/m.exec(s)[1],credential:c.createHash('sha256').update(token).digest('hex')}));";
/** Capabilities answer 503 while the agent cannot yet offer capacity (capability-health.ts), e.g. just after a restart. */
const CAPABILITIES_WAIT_MS = 30_000;
function capabilitiesReply(f: Fixture, credentialFile: string) {
  const deadline = Date.now() + CAPABILITIES_WAIT_MS;
  for (;;) {
    const reply = request(f.docker, {
      agent: f.agent,
      credentialFile,
      path: '/runner/v1/capabilities',
      user: '1000:1000',
    });
    if (reply.status !== 503 || Date.now() >= deadline) return reply;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  }
}
export function agentState(f: Fixture) {
  const credentialFile = join(f.home, 'data/config/agent-token');
  const state = serviceIdentity(f, f.agent);
  const reply = capabilitiesReply(f, credentialFile);
  assert.equal(reply.status, 200, `agent capabilities answered ${reply.status}`);
  const checked = validate('Capabilities', JSON.parse(reply.body));
  assert(checked.ok);
  return {
    state,
    journalAuthority: checked.value.journalAuthority,
    installationId: checked.value.observation.installationId,
    engines: checked.value.engines,
  };
}
/** Admission must reserve the actual shipped control-service ceilings. */
export function controlBudget(f: Fixture) {
  const ids = ['frontend', 'backend', 'agent'].map((service) => f.compose('ps', '-q', service));
  for (const id of ids) assert(/^[a-f0-9]{64}$/.test(id));
  const rows = f.docker.json<{ HostConfig: { NanoCpus: number; Memory: number; PidsLimit: number } }[]>([
    'inspect',
    ...ids,
  ]);
  assert.equal(rows.length, 3);
  const total = rows.reduce(
    (sum, row) => ({
      cpuMillis: sum.cpuMillis + row.HostConfig.NanoCpus / 1000000,
      memoryBytes: sum.memoryBytes + row.HostConfig.Memory,
      pids: sum.pids + row.HostConfig.PidsLimit,
    }),
    { cpuMillis: 0, memoryBytes: 0, pids: 0 },
  );
  const program =
    "const f=require('node:fs'),p=process.argv[1];if(f.statSync(p).size>131072)process.exit(3);console.log(JSON.stringify(JSON.parse(f.readFileSync(p,'utf8')).configuration.controlReserve));";
  const reserve = f.docker.json([
    'exec',
    '--user',
    '1000:1000',
    f.agent,
    'node',
    '-e',
    program,
    join(f.home, 'data/config/agent.json'),
  ]);
  assert.deepEqual(reserve, { ...total, outputBytes: 0, stagingBytes: 0 });
  return total;
}
export function targetCounts(f: Fixture, executions = 1) {
  const id = f.compose('ps', '-q', 'synthetic-target');
  assert(/^[a-f0-9]{64}$/.test(id));
  // A loaded runner can miss one 2 s read right after a restart; retry the read, never the counts.
  const program =
    "const read=n=>fetch('http://127.0.0.1:8080/counts',{signal:AbortSignal.timeout(5000)}).then(r=>r.text()).then(s=>{if(s.length>256)process.exit(3);console.log(s)}).catch(()=>n>1?new Promise(r=>setTimeout(r,500)).then(()=>read(n-1)):process.exit(2));read(5);";
  const counts = f.docker.json(['exec', id, 'node', '-e', program]);
  assert.deepEqual(counts, { ready: executions, work: executions, unexpected: 0 });
  return counts;
}
type EngineLimits = { readonly cpuMillis: number; readonly memoryBytes: number; readonly pids: number };
export interface EngineRow {
  Id: string;
  Image: string;
  State: { Running: boolean; ExitCode: number; OOMKilled: boolean };
  HostConfig: { NetworkMode: string; Memory: number; NanoCpus: number; PidsLimit: number };
}
/**
 * Adds this installation's engine containers present now to `into`, by id. The agent's runtime
 * reaper (decision 039) removes an exited engine container once its attempt is settled, on a
 * 60 s pass, so a slow host can lose one before a later read: capture each as its run or export
 * ends, then check them together with `engines`.
 */
export function engineSnapshot(f: Fixture, installation: string, into: Map<string, EngineRow>): void {
  const ids = f.docker.ownedIds(installation);
  if (ids.length === 0) return;
  for (const row of f.docker.json<EngineRow[]>(['inspect', ...ids])) into.set(row.Id, row);
}
/**
 * The run's and the export's engine containers, as captured. Each is held to the budget stored
 * on its own record: decision 036 sizes the run from organisation capacity at intake, so a fixed
 * value would only hold on one machine size.
 */
export function engines(
  f: Fixture,
  captured: ReadonlyMap<string, EngineRow>,
  budgets: { run: EngineLimits; export: EngineLimits },
) {
  const rows = [...captured.values()];
  assert.equal(rows.length, 2);
  const offline = f.docker.json<{ Id: string }[]>(['image', 'inspect', f.images.offline!])[0]!.Id;
  for (const row of rows) {
    const budget = row.Image === offline ? budgets.export : budgets.run;
    assert.equal(row.State.Running, false);
    assert.equal(row.State.ExitCode, 0);
    assert.equal(row.State.OOMKilled, false);
    assert.equal(row.HostConfig.Memory, budget.memoryBytes);
    assert.equal(row.HostConfig.NanoCpus, budget.cpuMillis * 1_000_000);
    assert.equal(row.HostConfig.PidsLimit, budget.pids);
  }
  assert.equal(rows.filter((row) => row.Image === offline).length, 1);
  assert.equal(rows.find((row) => row.Image === offline)!.HostConfig.NetworkMode, 'none');
  return rows;
}
/** Saves every project container's inspect and timestamped log tail in the evidence root. */
export async function captureContainers(f: Fixture): Promise<string[]> {
  const failures: string[] = [];
  let ids: string[] = [];
  try {
    ids = f.ids();
  } catch {
    failures.push('ps');
  }
  for (const id of ids) {
    try {
      await writeFile(join(f.root, id + '-inspect.json'), f.docker.run(['inspect', id]), { mode: 0o600 });
    } catch {
      failures.push('inspect');
    }
    try {
      await writeFile(join(f.root, id + '-logs.txt'), f.logs(id), { mode: 0o600 });
    } catch {
      failures.push('logs');
    }
  }
  return failures;
}
/** Captures containers first unless the caller already did (before any teardown of its own). */
export async function cleanup(f: Fixture, installation: string | undefined, captured?: readonly string[]) {
  const failures = captured ? [...captured] : await captureContainers(f);
  f.compose('stop');
  if (installation) {
    for (const id of f.docker.ownedIds(installation)) f.docker.run(['rm', '-f', id]);
  }
  f.compose('down');
  removeDataVolume(f.docker, f.project);
  assert.equal(f.ids().length, 0);
  if (installation) assert.equal(f.docker.ownedIds(installation).length, 0);
  assert.equal(f.docker.run(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${f.project}`]), '');
  return { verified: true, logFailures: failures };
}

function serviceIdentity(f: Fixture, id: string) {
  const credentialFile = join(f.home, 'data/config/agent-token');
  const state = f.docker.json<{ uid: number[]; gid: number[]; caps: string; credential: string }>([
    'exec',
    '--user',
    '1000:1000',
    id,
    'node',
    '-e',
    stateProgram,
    credentialFile,
  ]);
  assert.deepEqual(state.uid, [1000, 1000, 1000, 1000]);
  assert.deepEqual(state.gid, [1000, 1000, 1000, 1000]);
  assert(/^0+$/.test(state.caps));
  return state;
}
export function backendState(f: Fixture) {
  const id = f.compose('ps', '-q', 'backend');
  assert(/^[a-f0-9]{64}$/.test(id));
  return serviceIdentity(f, id);
}

const healthProgram =
  "const read=u=>fetch(u,{signal:AbortSignal.timeout(3000)}).then(async r=>{const t=await r.text();let body=null;try{body=t.length<=2048?JSON.parse(t):null}catch{}return{status:r.status,body}}).catch(e=>({status:null,error:String(e&&e.name).slice(0,32)}));Promise.all([read('http://127.0.0.1:4311/healthz'),read('http://127.0.0.1:4311/health/ready'),read('http://agent:4312/healthz')]).then(([backend,backendReady,agent])=>console.log(JSON.stringify({backend,backendReady,agent})));";
/**
 * Failure-time state, read before teardown: backend and agent health as each serves it (storage
 * status, latency p99, a `storage_stalled` reason, readiness and its reason) and the runner's load.
 * Each field is best effort; a failed read is recorded instead of thrown.
 */
export function failureState(f: Fixture) {
  const host = { loadavg: loadavg(), cpus: cpus().length, freeMemoryBytes: freemem(), totalMemoryBytes: totalmem() };
  let health: unknown;
  try {
    const id = f.compose('ps', '-q', 'backend');
    assert(/^[a-f0-9]{64}$/.test(id), 'no running backend');
    health = f.docker.json(['exec', '--user', '1000:1000', id, 'node', '-e', healthProgram]);
  } catch (error) {
    health = { unavailable: error instanceof Error ? error.message.slice(0, 160) : 'unknown' };
  }
  let stats: unknown;
  try {
    stats = f.docker
      .run([
        'stats',
        '--no-stream',
        '--format',
        '{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}} pids={{.PIDs}} io={{.BlockIO}}',
        ...f.ids(),
      ])
      .split('\n')
      .slice(0, 16);
  } catch {
    stats = null;
  }
  return { capturedAt: new Date().toISOString(), capturedAtMs: Math.round(performance.now()), host, health, stats };
}
/**
 * The failing phase's record, written before any teardown: the phase, the error, the last
 * public exchanges with their status and code, and `failureState`. Container logs follow in
 * `captureContainers`. Never throws: evidence must not replace the original failure.
 */
export async function writeFailureEvidence(f: Fixture, fields: Readonly<Record<string, unknown>>): Promise<void> {
  try {
    const record = { ...fields, lastResponses: recentExchanges(), state: failureState(f) };
    await writeFile(join(f.root, 'failure-evidence.json'), JSON.stringify(record, null, 2), { mode: 0o600 });
  } catch {
    /* The failure itself is still reported by the caller. */
  }
}
/** Error text and string cause for private evidence, bounded. */
export function failureText(error: unknown) {
  return {
    failure: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 1024) : 'Unknown failure',
    ...(error instanceof Error && typeof error.cause === 'string' ? { cause: error.cause.slice(0, 4096) } : {}),
    stack: error instanceof Error ? error.stack?.slice(0, 8192) : undefined,
  };
}
