import { expect, it } from 'vitest';
import { engineFacts, wallMs } from './engine.js';
import { bareArguments, bareName } from './bare.js';
import { budgetLimits } from './product.js';
import { trialRequests } from './target.js';
const id = 'a'.repeat(64);
function inspect(state: Record<string, unknown> = {}) {
  return {
    Id: id,
    Image: 'sha256:' + 'b'.repeat(64),
    State: {
      Running: false,
      ExitCode: 0,
      OOMKilled: false,
      StartedAt: '2026-12-16T10:00:00.100000000Z',
      FinishedAt: '2026-12-16T10:00:11.350000000Z',
      ...state,
    },
    HostConfig: { NanoCpus: 1e9, Memory: 536870912, MemorySwap: 536870912, PidsLimit: 128 },
    Config: { Labels: { 'dev.beetle.attempt': 'attempt' } },
    NetworkSettings: { Networks: { 'beetle-qual-0123abcd-targets': {} } },
  };
}
it('keeps closed container facts and measures Docker wall time', () => {
  const facts = engineFacts(inspect());
  expect(facts).toMatchObject({ id, attempt: 'attempt', networks: ['beetle-qual-0123abcd-targets'] });
  expect(facts.limits).toEqual({ nanoCpus: 1e9, memoryBytes: 536870912, memorySwapBytes: 536870912, pids: 128 });
  expect(wallMs(facts)).toBe(11250);
});
it('refuses a running, failed, killed or implausible engine', () => {
  expect(() => wallMs(engineFacts(inspect({ Running: true })))).toThrow();
  expect(() => wallMs(engineFacts(inspect({ ExitCode: 99 })))).toThrow();
  expect(() => wallMs(engineFacts(inspect({ OOMKilled: true })))).toThrow();
  expect(() => wallMs(engineFacts(inspect({ FinishedAt: '2026-12-16T10:00:00.500000000Z' })))).toThrow();
  expect(() => engineFacts({ ...inspect(), Id: 'short' })).toThrow();
});
it('runs bare k6 with exactly the product limits on the target network', () => {
  const limits = budgetLimits({ cpuMillis: 1500, memoryBytes: 536870912, pids: 128 });
  expect(limits).toEqual({ nanoCpus: 1.5e9, memoryBytes: 536870912, memorySwapBytes: 536870912, pids: 128 });
  const name = bareName('beetle-qual-0123abcd', 3);
  const args = bareArguments({ name, project: 'beetle-qual-0123abcd', network: 'net', image: 'sha256:x', limits });
  const flag = (key: string) => args[args.indexOf(key) + 1];
  expect([flag('--cpus'), flag('--memory'), flag('--memory-swap'), flag('--pids-limit')]).toEqual([
    '1.5',
    '536870912b',
    '536870912b',
    '128',
  ]);
  expect([flag('--network'), flag('--user'), flag('--entrypoint')]).toEqual(['net', '1000:1000', '/usr/local/bin/k6']);
  expect(args).toContain('--read-only');
  expect(args.slice(-4)).toEqual(['run', '--quiet', '--no-color', '-']);
  expect(() => bareName('other', 1)).toThrow();
  expect(() =>
    bareArguments({ name, project: 'p', network: 'n', image: 'i', limits: { ...limits, memorySwapBytes: 1 } }),
  ).toThrow();
});
it('accepts one readiness and 4000 work requests per trial only', () => {
  const before = { ready: 2, work: 8000, unexpected: 0 };
  expect(trialRequests(before, { ready: 3, work: 12000, unexpected: 0 })).toEqual({
    ready: 1,
    work: 4000,
    unexpected: 0,
  });
  expect(() => trialRequests(before, { ready: 3, work: 11999, unexpected: 0 })).toThrow();
  expect(() => trialRequests(before, { ready: 3, work: 12000, unexpected: 1 })).toThrow();
});
