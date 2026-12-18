import assert from 'node:assert/strict';
import { record } from '../../resources/values.js';
import type { TrialMeasure } from './aggregate.js';
import { controlRoles, modes, overhead } from './aggregate.js';
import { workPerTrial } from './target.js';
export const format = 'beetle-stack-overhead';
const phases = ['startup', 'export', 'trials'] as const;
/** Fixed failure codes; raw exceptions, logs and API bodies are never published. */
const codes = [
  ['Engine limits differ', 'limits-changed'],
  ['Engine image differs', 'image-changed'],
  ['Engine is not on the target network', 'network-changed'],
  ['Trial target requests differ', 'target-requests'],
  ['Engine container did not exit cleanly', 'engine-exit'],
  ['Engine wall outside', 'engine-wall'],
  ['Bare k6 exited non-zero', 'bare-exit'],
  ['did not appear', 'engine-discovery'],
  ['stop deadline', 'engine-deadline'],
  ['export profile missing', 'export-profile'],
  ['Public export', 'export'],
  ['Public run did not reach', 'run-settlement'],
  ['Public API failure', 'public-api'],
] as const;
export function failureCode(message: string): string {
  return codes.find(([text]) => message.includes(text))?.[1] ?? 'other';
}

function amount(value: unknown, maximum: number): number {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum);
  return value;
}
function optional(value: unknown, maximum: number): number | null {
  return value === null ? null : amount(value, maximum);
}
function sha256(value: unknown): string {
  assert(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
  return value;
}

function measureOf(input: unknown, index: number): TrialMeasure {
  const row = record(input);
  assert.equal(row.index, index);
  assert.equal(row.mode, modes[index]);
  return {
    index,
    mode: modes[index]!,
    engineWallMs: amount(row.engineWallMs, 120000),
    turnaroundMs: amount(row.turnaroundMs, 600000),
    engineCpuMs: optional(row.engineCpuMs, 600000),
    enginePeakMemoryBytes: optional(row.enginePeakMemoryBytes, 2 ** 40),
    controlCpuMs: optional(row.controlCpuMs, 1800000),
  };
}
function controlPeaks(input: unknown) {
  const controls = record(input);
  return Object.fromEntries(
    controlRoles.map((role) => {
      const usage = controls[role] === null ? null : record(controls[role]);
      return [role, usage === null ? null : amount(usage.peakMemoryBytes, 2 ** 40)];
    }),
  );
}
function trialOf(input: unknown, index: number, limits: unknown) {
  const row = record(input);
  const measure = measureOf(row.measure, index);
  const details = record(row.details);
  assert.deepEqual(details.limits, limits);
  assert.deepEqual(details.requests, { ready: 1, work: workPerTrial, unexpected: 0 });
  return {
    ...measure,
    turnaroundMs: Math.round(measure.turnaroundMs),
    engineSamples: amount(details.engineSamples, 128),
    sampleMisses: amount(details.sampleMisses, 4096),
    samplesTruncated: details.samplesTruncated === true,
    controlPeakMemoryBytes: controlPeaks(details.controls),
  };
}
function limitsOf(input: unknown) {
  const row = record(input);
  return {
    nanoCpus: amount(row.nanoCpus, 64e9),
    memoryBytes: amount(row.memoryBytes, 2 ** 40),
    memorySwapBytes: amount(row.memorySwapBytes, 2 ** 40),
    pids: amount(row.pids, 65536),
  };
}

/**
 * Revalidates a measured private outcome and recomputes the aggregate from the trials, so a
 * published figure never comes from the harness's own summary.
 */
export function publicFacts(raw: unknown, expected: { revision: string; architecture: string }) {
  const outcome = record(raw);
  assert.equal(outcome.status, 'measured');
  assert.equal(outcome.cleanupVerified, true);
  assert.equal(outcome.sourceRevision, expected.revision);
  assert.equal(outcome.architecture, expected.architecture);
  const results = record(outcome.results);
  const limits = limitsOf(results.limits);
  assert(Array.isArray(results.trials) && results.trials.length === modes.length);
  const trials = results.trials.map((trial, index) => trialOf(trial, index, limits));
  const environment = record(outcome.environment);
  return {
    limits,
    workPerTrial,
    scriptSha256: sha256(results.scriptSha256),
    targetSourceSha256: sha256(results.targetSourceSha256),
    host: { cpus: optional(environment.cpus, 1024), memoryBytes: optional(environment.memoryBytes, 2 ** 44) },
    trials,
    overhead: overhead(trials),
  };
}

export function failureFacts(raw: unknown) {
  const outcome = record(raw);
  const results = outcome.results;
  const failure = results && typeof results === 'object' ? record(results).failure : undefined;
  return {
    phase: phases.find((phase) => phase === outcome.phase) ?? 'unknown',
    code: typeof failure === 'string' ? failureCode(failure) : 'unknown',
    cleanupVerified: outcome.cleanupVerified === true,
  };
}

/**
 * Passed only with facts that meet every decision 070 limit, a clean harness, a successful run
 * and independently verified cleanup; `checks-failed` publishes the facts with the limits not met.
 */
export function publicStatus(input: {
  facts: { overhead: { verdict: { passed: boolean } } } | null;
  harnessDirty: boolean;
  executionSucceeded: boolean;
  cleanupSucceeded: boolean;
}): 'passed' | 'checks-failed' | 'failed' {
  if (input.facts === null || input.harnessDirty || !input.executionSucceeded || !input.cleanupSucceeded)
    return 'failed';
  return input.facts.overhead.verdict.passed ? 'passed' : 'checks-failed';
}
