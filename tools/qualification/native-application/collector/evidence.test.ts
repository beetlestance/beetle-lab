import { expect, it } from 'vitest';
import { modes } from './aggregate.js';
import { collectorImage } from './collector.js';
import { failureCode, failureFacts, publicFacts, publicStatus, startupSteps } from './evidence.js';
const revision = 'a'.repeat(40);
const counts = { resources: 1, metricPoints: 1, metricNames: 1, serverSpans: 1, clientSpans: 1, logRecords: 1 };
function outcome(overrides: Record<string, unknown> = {}, results: Record<string, unknown> = {}) {
  return {
    status: 'passed',
    phase: 'evidence',
    cleanupVerified: true,
    sourceRevision: revision,
    architecture: 'arm64',
    environment: { cpus: 4, memoryBytes: 2 ** 34 },
    results: {
      collectorImage,
      trials: modes.map((mode, index) => ({
        index,
        mode,
        engineWallMs: 10000,
        turnaroundMs: 12000.4,
        controlCpuMs: null,
      })),
      degraded: [
        { case: 'paused', engineWallMs: 10000, turnaroundMs: 12000, failureLines: 1, dropLines: 1 },
        { case: 'stopped', engineWallMs: 10000, turnaroundMs: 12000, failureLines: 1, dropLines: 0 },
      ],
      delivery: {
        lines: 10,
        bytes: 1000,
        services: { backend: counts, agent: counts },
        linkedAgentSpans: 1,
        canaries: 6,
        problems: [],
      },
      healthy: { failureLines: 0, dropLines: 0 },
      ...results,
    },
    ...overrides,
  };
}
const expected = { revision, architecture: 'arm64' };
it('recomputes the verdict from the private trials rather than trusting the harness', () => {
  const facts = publicFacts(outcome(), expected);
  expect(facts.passed).toBe(true);
  expect(facts.trials[0]!.turnaroundMs).toBe(12000);
  expect(facts.comparison.targetMet).toBe(true);
  const noisy = publicFacts(outcome({}, { healthy: { failureLines: 1, dropLines: 0 } }), expected);
  expect(noisy.passed).toBe(false);
  const problems = outcome({}, { delivery: { ...outcome().results.delivery, problems: ['logs-missing'] } });
  expect(publicFacts(problems, expected).passed).toBe(false);
});
it('refuses outcomes without verified cleanup, of another revision or with free-text problems', () => {
  expect(() => publicFacts(outcome({ cleanupVerified: false }), expected)).toThrow();
  expect(() => publicFacts(outcome({ sourceRevision: 'b'.repeat(40) }), expected)).toThrow();
  const text = outcome({}, { delivery: { ...outcome().results.delivery, problems: ['leaked value abc'] } });
  expect(() => publicFacts(text, expected)).toThrow();
  expect(() => publicFacts(outcome({}, { collectorImage: 'otel/other' }), expected)).toThrow();
});
it('publishes fixed failure codes and a status that needs every condition', () => {
  expect(failureCode('Collector readiness deadline')).toBe('collector');
  expect(failureCode('something private')).toBe('other');
  expect(failureFacts({ phase: 'degraded', cleanupVerified: true, results: { failure: 'Export file bound' } })).toEqual(
    { phase: 'degraded', code: 'export-bound', startupStep: 'unknown', cleanupVerified: true },
  );
  const clean = { harnessDirty: false, executionSucceeded: true, cleanupSucceeded: true };
  expect(publicStatus({ facts: { passed: true }, ...clean })).toBe('passed');
  expect(publicStatus({ facts: { passed: false }, ...clean })).toBe('checks-failed');
  expect(publicStatus({ facts: { passed: true }, ...clean, harnessDirty: true })).toBe('failed');
  expect(publicStatus({ facts: null, ...clean })).toBe('failed');
});
it('codes Compose failures and bare assertions without publishing their private text', () => {
  const path = 'Compose up failed; private diagnostics: /runner/Collector/compose-3-up.log';
  expect(failureCode(path)).toBe('compose');
  expect(failureCode('Compose ps failed; private diagnostics: /x', true)).toBe('compose');
  expect(failureCode('The expression evaluated to a falsy value:\n\n  assert(secret)\n', true)).toBe('assertion');
  expect(failureCode('Agent credential unreadable', true)).toBe('agent-credential');
  expect(failureCode('Expected values to be strictly equal', false)).toBe('other');
  expect(failureCode('Startup Compose failed')).toBe('other');
  const facts = failureFacts({
    phase: 'startup',
    cleanupVerified: true,
    results: { failure: path, failureAssertion: false, startupStep: 'up-on-nostart' },
  });
  expect(facts).toEqual({ phase: 'startup', code: 'compose', startupStep: 'up-on-nostart', cleanupVerified: true });
  expect(JSON.stringify(facts)).not.toContain('/runner');
});
it('publishes only a declared startup step, in run order, and refuses anything else', () => {
  expect(startupSteps).toEqual([
    'prepare-off',
    'prepare-on',
    'up-off',
    'up-on-nostart',
    'collector',
    'up-on',
    'open-off',
    'open-on',
    'credential',
    'started',
  ]);
  for (const step of startupSteps)
    expect(failureFacts({ phase: 'startup', results: { startupStep: step } }).startupStep).toBe(step);
  for (const step of ['PRIVATE-CANARY', 'up', 3, null, ['collector'], { step: 'collector' }])
    expect(failureFacts({ phase: 'startup', results: { startupStep: step } }).startupStep).toBe('unknown');
  expect(failureFacts({ phase: 'startup' })).toMatchObject({ code: 'unknown', startupStep: 'unknown' });
  const flagged = failureFacts({ phase: 'trials', results: { failure: 'private', failureAssertion: 'yes' } });
  expect(flagged.code).toBe('other');
});
