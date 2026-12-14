import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { createK6ConfigSchema } from '@beetle/contracts/engine-config/k6';
import type { SuiteRevision } from '@beetle/contracts/api';
import {
  agentHealth,
  containerFacts,
  deferralHeld,
  stallEvents,
  stallSuite,
  stoppedIncomplete,
  unchanged,
} from './agent-stall-values.js';

const plan = (config: Record<string, unknown>) => config.loadPlan as { scenarios: unknown[] };
const source = (JSON.parse(readFileSync('contracts/fixtures/api/valid/suite-revision.json', 'utf8')) as SuiteRevision)
  .config;

it('builds a 210 s active suite and a one-request offered suite against the synthetic target', () => {
  const long = stallSuite(source, 'long');
  const short = stallSuite(source, 'short');
  expect(plan(long).scenarios).toEqual([
    {
      id: 'main',
      name: 'Main',
      startTime: '0s',
      gracefulStop: '0s',
      executor: 'constant-vus',
      vus: 1,
      duration: '210s',
    },
  ]);
  expect(plan(short).scenarios[0]).toMatchObject({ executor: 'per-vu-iterations', iterations: 1 });
  expect((long.selections as { entries: { wait: { durationMs: number } }[] }[])[0]!.entries[0]!.wait.durationMs).toBe(
    1000,
  );
  expect(long.target).toBe('http://target:8080');
  // The installed k6 configuration schema accepts both, as the backend will at revision intake.
  const schema = createK6ConfigSchema((text) => createHash('sha256').update(text).digest('hex'));
  for (const config of [long, short, { ...short, target: 'http://synthetic-target:8080' }])
    expect(schema.validate(config)).toBe(true);
});
it('reads only the exact stalled and ok agent health replies', () => {
  const stalled = {
    status: 503,
    body: { status: 'unavailable', storage: 'ready', storageLatency: { p99Ms: 3 }, stall: 'storage_stalled' },
  };
  expect(agentHealth(stalled)).toBe('stalled');
  expect(agentHealth({ status: 200, body: { status: 'ok', storage: 'ready', storageLatency: { p99Ms: null } } })).toBe(
    'ok',
  );
  for (const other of [
    null,
    { status: null },
    { status: 503, body: { status: 'unavailable', storage: 'unavailable' } },
    { status: 200, body: { status: 'ok', stall: 'storage_stalled' } },
    { ...stalled, status: 200 },
  ])
    expect(agentHealth(other)).toBe('other');
});
it('treats any restart or a changed start time as an exit', () => {
  const row = { State: { Status: 'running', StartedAt: '2026-12-13T10:00:00Z' }, RestartCount: 0 };
  const before = containerFacts(row);
  expect(unchanged(before, containerFacts(row))).toBe(true);
  expect(unchanged(before, containerFacts({ ...row, RestartCount: 1 }))).toBe(false);
  expect(
    unchanged(before, containerFacts({ ...row, State: { ...row.State, StartedAt: '2026-12-13T10:01:00Z' } })),
  ).toBe(false);
  expect(unchanged(before, containerFacts({ ...row, State: { ...row.State, Status: 'exited' } }))).toBe(false);
  expect(() => containerFacts({ State: { Status: 'running' }, RestartCount: 0 })).toThrow();
});
it('collects only the agent stall events with their fixed owners', () => {
  const logs = [
    '2026-12-13T10:00:00Z {"component":"agent","event":"storage_stalled","owner":"collection","forMs":30012}',
    '2026-12-13T10:00:01Z {"component":"backend","event":"storage_stalled","owner":"output_files","forMs":1}',
    '2026-12-13T10:01:00Z {"component":"agent","event":"storage_stall_cleared","owner":"collection","forMs":61000}',
    'not json {"component":"agent",',
  ].join('\n');
  expect(stallEvents(logs)).toEqual({ stalled: ['collection'], cleared: ['collection'] });
});
it('holds the deferral only if the offered run waits and the active run has not ended', () => {
  const good = Array.from({ length: 15 }, () => ({ active: 'active', offered: 'queued', health: 'stalled' }));
  expect(deferralHeld(good)).toBe(true);
  expect(deferralHeld([...good, { active: 'finalizing', offered: 'queued', health: 'stalled' }])).toBe(true);
  expect(deferralHeld([...good, { active: 'errored', offered: 'queued', health: 'stalled' }])).toBe(false);
  expect(deferralHeld(good.slice(0, 9))).toBe(false);
  expect(deferralHeld([...good, { active: 'active', offered: 'active', health: 'stalled' }])).toBe(false);
  expect(deferralHeld([...good, { active: 'finished', offered: 'queued', health: 'stalled' }])).toBe(false);
  expect(deferralHeld([...good, { active: 'active', offered: 'queued', health: 'ok' }])).toBe(false);
});
it('accepts only an errored run stopped for an incomplete artefact scan', () => {
  expect(stoppedIncomplete({ state: 'errored', reason: 'artifact_incomplete' })).toBe(true);
  expect(stoppedIncomplete({ state: 'finished', reason: null })).toBe(false);
  expect(stoppedIncomplete({ state: 'errored', reason: 'timeout' })).toBe(false);
  expect(stoppedIncomplete({ state: 'cancelled', reason: 'artifact_incomplete' })).toBe(false);
});
