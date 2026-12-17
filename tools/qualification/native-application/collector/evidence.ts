/** Revalidates the private outcome into the closed public report; figures are recomputed, not copied. */
import assert from 'node:assert/strict';
import { record } from '../../resources/values.js';
import type { CollectorTrial, DegradedTrial } from './aggregate.js';
import { comparison, degradedCases, degradedVerdict, modes } from './aggregate.js';
import { collectorImage } from './collector.js';
import { services } from './otlp.js';
export const format = 'beetle-collector-qualification';
const phases = ['startup', 'trials', 'coverage', 'degraded', 'evidence'] as const;
/** The startup steps in order; the last one marked is the step a startup failure stopped in (run.ts start()). */
export const startupSteps = [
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
] as const;
/** Fixed failure codes; raw exceptions, logs, export content and API bodies are never published. */
const codes = [
  ['Collector', 'collector'],
  ['Control network missing', 'collector-network'],
  ['Export file bound', 'export-bound'],
  ['Agent credential unreadable', 'agent-credential'],
  ['OTEL_ variable', 'harness-environment'],
  ['Engine limits differ', 'limits-changed'],
  ['Engine image differs', 'image-changed'],
  ['Trial target requests differ', 'target-requests'],
  ['Engine container did not exit cleanly', 'engine-exit'],
  ['Engine wall outside', 'engine-wall'],
  ['did not appear', 'engine-discovery'],
  ['stop deadline', 'engine-deadline'],
  ['Public run did not reach', 'run-settlement'],
  ['readiness deadline', 'readiness'],
  ['Public API failure', 'public-api'],
] as const;
/**
 * A Compose command failure (compose/process.ts) is matched first: its message names a private
 * diagnostics path. An assertion without a known message keeps only its class.
 */
export function failureCode(message: string, assertion = false): string {
  if (message.startsWith('Compose ')) return 'compose';
  // A Node file-system error names a private path after its code; only the class is kept.
  if (/^(?:ENOENT|EEXIST|EACCES|EPERM|ENOTDIR): /.test(message)) return 'filesystem';
  return codes.find(([text]) => message.includes(text))?.[1] ?? (assertion ? 'assertion' : 'other');
}

function amount(value: unknown, maximum: number): number {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximum);
  return value;
}
function optional(value: unknown, maximum: number): number | null {
  return value === null ? null : amount(value, maximum);
}
function trialOf(input: unknown, index: number): CollectorTrial {
  const row = record(input);
  assert.equal(row.index, index);
  assert.equal(row.mode, modes[index]);
  return {
    index,
    mode: modes[index]!,
    engineWallMs: amount(row.engineWallMs, 120000),
    turnaroundMs: Math.round(amount(row.turnaroundMs, 600000)),
    controlCpuMs: optional(row.controlCpuMs, 1800000),
  };
}
function degradedOf(input: unknown, index: number): DegradedTrial {
  const row = record(input);
  assert.equal(row.case, degradedCases[index]);
  return {
    case: degradedCases[index]!,
    engineWallMs: amount(row.engineWallMs, 120000),
    turnaroundMs: Math.round(amount(row.turnaroundMs, 600000)),
    failureLines: amount(row.failureLines, 4096),
    dropLines: amount(row.dropLines, 4096),
  };
}
const problemCode = /^[a-z-]{1,48}(?::(?:backend|agent))?$/;
function deliveryOf(input: unknown) {
  const row = record(input);
  assert(Array.isArray(row.problems) && row.problems.length <= 64);
  const problems = row.problems.map((problem) => {
    assert(typeof problem === 'string' && problemCode.test(problem));
    return problem;
  });
  const counts = record(row.services);
  const keys = ['resources', 'metricPoints', 'metricNames', 'serverSpans', 'clientSpans', 'logRecords'];
  return {
    lines: amount(row.lines, 100000),
    bytes: amount(row.bytes, 64 * 1024 * 1024),
    services: Object.fromEntries(
      services.map((service) => {
        const values = record(counts[service]);
        return [service, Object.fromEntries(keys.map((key) => [key, amount(values[key], 10_000_000)]))];
      }),
    ),
    linkedAgentSpans: amount(row.linkedAgentSpans, 10_000_000),
    canaries: amount(row.canaries, 64),
    problems,
  };
}
function lines(input: unknown) {
  const row = record(input);
  return { failureLines: amount(row.failureLines, 4096), dropLines: amount(row.dropLines, 4096) };
}

/** Only a completed outcome with verified cleanup becomes facts; the verdict is recomputed here. */
export function publicFacts(raw: unknown, expected: { revision: string; architecture: string }) {
  const outcome = record(raw);
  assert(['passed', 'checks-failed'].includes(String(outcome.status)));
  assert.equal(outcome.cleanupVerified, true);
  assert.equal(outcome.sourceRevision, expected.revision);
  assert.equal(outcome.architecture, expected.architecture);
  const results = record(outcome.results);
  assert.equal(results.collectorImage, collectorImage);
  assert(Array.isArray(results.trials) && results.trials.length === modes.length);
  assert(Array.isArray(results.degraded) && results.degraded.length === degradedCases.length);
  const trials = results.trials.map(trialOf);
  const degraded = results.degraded.map(degradedOf);
  const delivery = deliveryOf(results.delivery);
  const healthy = lines(results.healthy);
  const compared = comparison(trials);
  const slow = degradedVerdict(trials, degraded);
  const quiet = healthy.failureLines === 0 && healthy.dropLines === 0;
  const environment = record(outcome.environment);
  return {
    collectorImage,
    host: { cpus: optional(environment.cpus, 1024), memoryBytes: optional(environment.memoryBytes, 2 ** 44) },
    trials,
    comparison: compared,
    delivery,
    healthyCollector: { ...healthy, quiet },
    degraded: slow,
    passed: compared.targetMet && delivery.problems.length === 0 && quiet && slow.passed,
  };
}

export function failureFacts(raw: unknown) {
  const outcome = record(raw);
  const results = outcome.results;
  const row = results && typeof results === 'object' ? record(results) : {};
  return {
    phase: phases.find((phase) => phase === outcome.phase) ?? 'unknown',
    code: typeof row.failure === 'string' ? failureCode(row.failure, row.failureAssertion === true) : 'unknown',
    startupStep: startupSteps.find((step) => step === row.startupStep) ?? 'unknown',
    cleanupVerified: outcome.cleanupVerified === true,
  };
}

/** Passed only with passing facts, a clean harness, a successful run and independently verified cleanup. */
export function publicStatus(input: {
  facts: { passed: boolean } | null;
  harnessDirty: boolean;
  executionSucceeded: boolean;
  cleanupSucceeded: boolean;
}): 'passed' | 'checks-failed' | 'failed' {
  if (input.facts === null || input.harnessDirty || !input.cleanupSucceeded) return 'failed';
  return input.facts.passed && input.executionSucceeded ? 'passed' : 'checks-failed';
}
