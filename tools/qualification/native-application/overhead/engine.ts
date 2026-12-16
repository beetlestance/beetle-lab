import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import type { DockerTransport } from '../../../../agent/src/backends/docker/index.js';
import { record } from '../../resources/values.js';
export interface Limits {
  readonly nanoCpus: number;
  readonly memoryBytes: number;
  readonly memorySwapBytes: number;
  readonly pids: number;
}
function integer(value: unknown): number {
  assert(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}
function text(value: unknown, maximum = 256): string {
  assert(typeof value === 'string' && value.length <= maximum);
  return value;
}

/** Closed facts of one container; the inspect body itself is never kept. */
export function engineFacts(input: unknown) {
  const body = record(input);
  const state = record(body.State);
  const host = record(body.HostConfig);
  const labels = record(record(body.Config).Labels ?? {});
  const networks = Object.keys(record(record(body.NetworkSettings).Networks ?? {}));
  assert(networks.length <= 8);
  const id = text(body.Id);
  assert(/^[a-f0-9]{64}$/.test(id));
  return {
    id,
    image: text(body.Image),
    running: state.Running === true,
    exitCode: integer(state.ExitCode),
    oomKilled: state.OOMKilled === true,
    startedAt: text(state.StartedAt, 64),
    finishedAt: text(state.FinishedAt, 64),
    limits: {
      nanoCpus: integer(host.NanoCpus),
      memoryBytes: integer(host.Memory),
      memorySwapBytes: integer(host.MemorySwap),
      pids: integer(host.PidsLimit),
    } satisfies Limits,
    attempt: typeof labels['dev.beetle.attempt'] === 'string' ? labels['dev.beetle.attempt'] : null,
    networks: networks.map((name) => text(name)).sort(),
  };
}
export type EngineFacts = ReturnType<typeof engineFacts>;

/** Docker's own start and finish times; the same clock for both modes. */
export function wallMs(facts: EngineFacts): number {
  assert(!facts.running && facts.exitCode === 0 && !facts.oomKilled, 'Engine container did not exit cleanly');
  const value = Date.parse(facts.finishedAt) - Date.parse(facts.startedAt);
  assert(Number.isFinite(value) && value >= 1000 && value < 120000, 'Engine wall outside 1-120 s');
  return value;
}

export async function inspectContainer(transport: DockerTransport, id: string): Promise<EngineFacts | null> {
  assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id));
  const response = await transport.request({
    method: 'GET',
    path: '/v1.47/containers/' + id + '/json',
    deadline: performance.now() + 2000,
    signal: AbortSignal.timeout(2000),
  });
  assert(response.ok);
  if (response.status === 404) return null;
  assert.equal(response.status, 200);
  return engineFacts(response.body);
}

/** Polls every 250 ms until the container has stopped; its facts are read before any reaper. */
export async function stopped(transport: DockerTransport, id: string, timeoutMs: number): Promise<EngineFacts> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const facts = await inspectContainer(transport, id);
    assert(facts, 'Engine container disappeared before its facts were read');
    if (!facts.running && facts.finishedAt > facts.startedAt) return facts;
    await delay(250);
  }
  throw Error('Engine container stop deadline');
}

export async function labelled(transport: DockerTransport, label: string): Promise<string[]> {
  assert(/^[a-z.]+=[A-Za-z0-9-]{1,64}$/.test(label));
  const filters = encodeURIComponent(JSON.stringify({ label: [label] }));
  const response = await transport.request({
    method: 'GET',
    path: `/v1.47/containers/json?all=true&filters=${filters}`,
    deadline: performance.now() + 2000,
    signal: AbortSignal.timeout(2000),
  });
  assert(response.ok && response.status === 200 && Array.isArray(response.body) && response.body.length <= 64);
  return response.body.map((row) => text(record(row).Id));
}

/** Bounded Docker CLI call; output is truncated to its last 64 KiB, never parsed. */
export function dockerCommand(input: { context: string; args: string[]; stdin?: Buffer; timeoutMs: number }) {
  const env: NodeJS.ProcessEnv = { ...process.env, DOCKER_API_VERSION: '1.47' };
  delete env.DOCKER_HOST;
  delete env.DOCKER_CONTEXT;
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn('docker', ['--context', input.context, ...input.args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: input.timeoutMs,
      killSignal: 'SIGKILL',
    });
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-65536);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, output }));
    child.stdin.end(input.stdin ?? Buffer.alloc(0));
  });
}
