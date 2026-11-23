import { expect, it } from 'vitest';
import type { EngineResult } from '@beetle/contracts';
import type { RunMetricOverview } from '@beetle/contracts/api';
import { noResponse, runCause, stopOffset } from './cause.js';

type Inputs = Parameters<typeof runCause>[0];
const mib = 1024 * 1024;
const run = {
  state: 'errored',
  outcome: null,
  reason: 'memory_limit',
  budget: { memoryBytes: 512 * mib },
  startedAt: '2026-01-01T00:00:00.000Z',
} as unknown as Inputs['run'];
const inconclusive = { ...run, state: 'completed', outcome: 'inconclusive', reason: null } as unknown as Inputs['run'];
const result = (status: string, reason: string | null, unknown = 0) =>
  ({
    execution: { status, exitCode: 1, stoppedAt: '2026-01-01T00:01:45.000Z', reason },
    requiredAssertions: { required: unknown, passed: 0, failed: 0, unknown },
  }) as unknown as EngineResult;
const overview = (requests: number, failed: number, max: number) =>
  ({
    requestCount: requests,
    failure: { numerator: failed, sampleCount: requests, ratio: 1 },
    latency: { max },
  }) as unknown as RunMetricOverview;

it('leads an out-of-memory stop with the cause and lists the recorded facts', () => {
  const cause = runCause({
    run,
    result: result('failed', 'artifact_incomplete'),
    overview: null,
    evidence: {
      memory: { peakBytes: 511 * mib, at: '' },
      exit: { exitCode: 1, oomKilled: true, reason: 'memory_limit', at: '' },
    },
  });
  expect(cause?.lead).toBe('k6 ran out of memory at 01:45 and was stopped, so thresholds could not be judged.');
  expect(cause!.rows.map((row) => row.label)).toEqual([
    'Memory',
    'Stopped',
    'Exit code',
    'Killed by',
    'Run stop reason',
    'Engine result reason',
  ]);
  expect(cause!.rows.at(-1)).toEqual({ label: 'Engine result reason', value: 'artifact_incomplete', code: true });
});

it('explains an inconclusive run where no request got a response', () => {
  const cause = runCause({
    run: inconclusive,
    result: result('completed', null, 30),
    overview: overview(5400, 5400, 0),
    evidence: null,
  });
  expect(cause?.lead).toBe('Every request failed without a response, so no check could be evaluated.');
  expect(cause?.rows.slice(0, 3)).toEqual([
    { label: 'Requests', value: '5,400 sent, 5,400 failed' },
    { label: 'Longest request', value: '0 ms (no response was received)' },
    { label: 'Required checks (30)', value: '0 passed, 0 failed, 30 not evaluated' },
  ]);
});

it('says how many checks went unevaluated when responses did arrive', () => {
  const cause = runCause({
    run: inconclusive,
    result: result('completed', null, 4),
    overview: overview(100, 3, 250),
    evidence: null,
  });
  expect(cause?.lead).toBe('The engine did not reach a verdict: 4 of 4 required checks could not be evaluated.');
});

it('stays silent for failed and cancelled runs without a stop', () => {
  for (const state of ['completed', 'cancelled']) {
    const quiet = { ...run, state, outcome: 'failed', reason: null } as unknown as Inputs['run'];
    expect(runCause({ run: quiet, result: null, overview: null, evidence: null })).toBeNull();
  }
});

it('only proves no response when every request failed and nothing took time', () => {
  expect(noResponse(overview(10, 10, 0))).toEqual({ requests: 10 });
  expect(noResponse(overview(10, 9, 0))).toBeNull();
  expect(noResponse(overview(10, 10, 12))).toBeNull();
  expect(noResponse(null)).toBeNull();
  expect(stopOffset(run, null)).toBeNull();
});
