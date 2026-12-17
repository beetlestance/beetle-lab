import { expect, it } from 'vitest';
import type { ApiClientResult } from '@beetle/contracts/api';
import { awaitStableBackend, classify, pollAcrossRestarts, STABLE_MS } from './restart.js';
import type { BackendState, Clock } from './restart.js';

function fakeClock(): Clock & { elapsed: number } {
  const clock = {
    elapsed: 0,
    now: () => clock.elapsed,
    sleep: async (ms: number) => {
      clock.elapsed += ms;
    },
  };
  return clock;
}
const id = 'a'.repeat(64);
const up = (restarts: number, health = 'healthy', other = id): BackendState => ({
  id: other,
  restarts,
  running: true,
  health,
});

it('retries gateway and transport failures, signs in again on 401 and fails on anything else', () => {
  expect(classify({ kind: 'response', status: 502 })).toBe('retry');
  expect(classify({ kind: 'protocol', status: 503 })).toBe('retry');
  expect(classify({ kind: 'transport' })).toBe('retry');
  expect(classify({ kind: 'timeout' })).toBe('retry');
  expect(classify({ kind: 'protocol', status: 401 })).toBe('reconnect');
  for (const error of [
    { kind: 'protocol', status: 404 },
    { kind: 'protocol', status: 409 },
    { kind: 'protocol', status: 500 },
    { kind: 'response', status: 200 },
    { kind: 'request' },
    { kind: 'cancelled' },
  ])
    expect(classify(error)).toBe('fatal');
});

it('waits until a healthy backend keeps its container and restart count for the stable window', async () => {
  const clock = fakeClock();
  // Starting, then a fail-stop (restart 2), a replaced container, then steady.
  const sequence = [null, up(1, 'starting'), up(1), up(2), up(2, 'healthy', 'b'.repeat(64)), up(3)];
  let reads = 0;
  const read = () => sequence[reads++] ?? up(3);
  const state = await awaitStableBackend(read, 60_000, clock);
  expect(state.restarts).toBe(3);
  expect(clock.elapsed).toBeGreaterThanOrEqual(5000 + STABLE_MS);
});

it('treats an inspect failure as unsettled and gives up at the deadline', async () => {
  const clock = fakeClock();
  let reads = 0;
  const flapping = () => {
    reads++;
    if (reads % 3 === 0) throw Error('No such container');
    return up(reads);
  };
  await expect(awaitStableBackend(flapping, 30_000, clock)).rejects.toThrow('did not stay healthy');
  expect(clock.elapsed).toBeLessThanOrEqual(31_000);
  const stopped = () => ({ ...up(0), running: false });
  await expect(awaitStableBackend(stopped, 10_000, fakeClock())).rejects.toThrow('did not stay healthy');
});

type Row = { state: string };
const ok = (state: string): ApiClientResult<Row> => ({ ok: true, value: { state } });
const failed = (kind: 'response' | 'protocol' | 'transport', status?: number): ApiClientResult<Row> => ({
  ok: false,
  error: status === undefined ? { kind } : { kind, status },
});

function harness(answers: ApiClientResult<Row>[], deadline = 300_000) {
  const clock = fakeClock();
  const log: string[] = [];
  let session = 0;
  const tolerance = {
    deadline,
    clock,
    stable: async () => {
      log.push('stable');
    },
    reconnect: async () => {
      log.push('reconnect');
      return ++session;
    },
  };
  const read = async (client: number) => {
    log.push(`read:${client}`);
    return answers.shift() ?? ok('active');
  };
  return { clock, log, run: () => pollAcrossRestarts(tolerance, 0, read, (row) => row.state === 'errored', 'missed') };
}

it('polls through a 502, a transport failure and a lost session to the terminal state', async () => {
  const h = harness([
    ok('active'),
    failed('response', 502),
    failed('transport'),
    failed('protocol', 401),
    ok('errored'),
  ]);
  const result = await h.run();
  expect(result).toEqual({ row: { state: 'errored' }, client: 1 });
  expect(h.log).toEqual([
    'stable',
    'read:0',
    'read:0',
    'stable',
    'read:0',
    'stable',
    'read:0',
    'stable',
    'reconnect',
    'read:1',
  ]);
});

it('keeps the deadline and refuses a non-retryable failure', async () => {
  const late = harness([], 10_000);
  await expect(late.run()).rejects.toThrow('missed');
  expect(late.clock.elapsed).toBeLessThanOrEqual(12_000);
  const refused = harness([failed('response', 502), failed('protocol', 404)]);
  await expect(refused.run()).rejects.toThrow('Public API failure: protocol/404/none');
});
