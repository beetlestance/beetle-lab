import { expect, it } from 'vitest';
import { failureCode, failureFacts, publicFacts, publicStatus } from './evidence.js';
import { trials } from './trials-fixture.js';
const revision = 'c'.repeat(40);
const limits = { nanoCpus: 1e9, memoryBytes: 536870912, memorySwapBytes: 536870912, pids: 128 };
const usage = { samples: 12, windowMs: 11000, cpuMs: 300, peakMemoryBytes: 90e6 };
function outcome() {
  return {
    status: 'measured',
    phase: 'trials',
    cleanupVerified: true,
    sourceRevision: revision,
    architecture: 'arm64',
    environment: { cpus: 4, memoryBytes: 16e9, dockerVersion: '28.0.0' },
    results: {
      scriptSha256: 'd'.repeat(64),
      targetSourceSha256: 'e'.repeat(64),
      limits,
      trials: trials().map((measure) => ({
        measure: { ...measure, turnaroundMs: measure.turnaroundMs + 0.4 },
        details: {
          limits,
          requests: { ready: 1, work: 4000, unexpected: 0 },
          engineSamples: 11,
          controls: { frontend: usage, backend: usage, agent: null },
          sampleMisses: 0,
          samplesTruncated: false,
          privateNote: 'never published',
        },
      })),
      overhead: { engineWall: 'harness summary is ignored' },
    },
  };
}
it('recomputes the aggregate from closed trial facts and drops private fields', () => {
  const facts = publicFacts(outcome(), { revision, architecture: 'arm64' });
  expect(facts.overhead.engineWall.additionalPercent?.median).toBeCloseTo(10);
  expect(facts.trials[3]).toMatchObject({
    turnaroundMs: 20000,
    controlPeakMemoryBytes: { agent: null, backend: 90e6 },
  });
  expect(JSON.stringify(facts)).not.toContain('never published');
  expect(JSON.stringify(facts)).not.toContain('harness summary');
  expect(facts.host).toEqual({ cpus: 4, memoryBytes: 16e9 });
  expect(facts.overhead.verdict).toMatchObject({ passed: false, notMet: ['k6-memory'] });
});
it('refuses failed, foreign, changed-limit or incomplete outcomes', () => {
  const expected = { revision, architecture: 'arm64' };
  expect(() => publicFacts({ ...outcome(), status: 'failed' }, expected)).toThrow();
  expect(() => publicFacts(outcome(), { revision: 'f'.repeat(40), architecture: 'arm64' })).toThrow();
  expect(() => publicFacts({ ...outcome(), cleanupVerified: false }, expected)).toThrow();
  const changed = outcome();
  changed.results.trials[5]!.details.limits = { ...limits, pids: 64 };
  expect(() => publicFacts(changed, expected)).toThrow();
  const short = outcome();
  short.results.trials.pop();
  expect(() => publicFacts(short, expected)).toThrow();
  const requests = outcome();
  requests.results.trials[4]!.details.requests.work = 3999;
  expect(() => publicFacts(requests, expected)).toThrow();
});
it('publishes only fixed failure codes and fails the report on a limit not met', () => {
  expect(failureCode('Engine limits differ between modes')).toBe('limits-changed');
  expect(failureCode('Bare k6 exited non-zero')).toBe('bare-exit');
  expect(failureCode('secret text at /home/x')).toBe('other');
  expect(
    failureFacts({ phase: 'trials', cleanupVerified: true, results: { failure: 'Trial target requests differ' } }),
  ).toEqual({ phase: 'trials', code: 'target-requests', cleanupVerified: true });
  expect(failureFacts({ phase: 'elsewhere', results: {} })).toMatchObject({ phase: 'unknown', code: 'unknown' });
  const passing = { overhead: { verdict: { passed: true } } };
  const clean = { facts: passing, harnessDirty: false, executionSucceeded: true, cleanupSucceeded: true };
  expect(publicStatus(clean)).toBe('passed');
  expect(publicStatus({ ...clean, facts: { overhead: { verdict: { passed: false } } } })).toBe('checks-failed');
  expect(publicStatus({ ...clean, executionSucceeded: false })).toBe('failed');
  expect(publicStatus({ ...clean, facts: null })).toBe('failed');
  expect(publicStatus({ ...clean, harnessDirty: true })).toBe('failed');
  expect(publicStatus({ ...clean, cleanupSucceeded: false })).toBe('failed');
});
