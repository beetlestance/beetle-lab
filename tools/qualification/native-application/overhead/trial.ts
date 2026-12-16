import assert from 'node:assert/strict';
import type { DockerTransport } from '../../../../agent/src/backends/docker/index.js';
import type { ControlRole, Mode, TrialMeasure } from './aggregate.js';
import { controlRoles } from './aggregate.js';
import type { EngineFacts, Limits } from './engine.js';
import { wallMs } from './engine.js';
import type { Counts } from './target.js';
import { trialRequests } from './target.js';
import type { Sampler } from './usage.js';
import { controlTotal, controlUsage, engineUsage, startSampler } from './usage.js';
/** What every trial shares: same host, target network, engine image and control containers. */
export interface TrialContext {
  readonly context: string;
  readonly transport: DockerTransport;
  readonly project: string;
  readonly network: string;
  readonly engineImage: string;
  readonly controls: readonly { readonly role: ControlRole; readonly id: string }[];
  readonly counts: () => Counts;
}

export function sameLimits(actual: Limits, expected: Limits) {
  assert.deepEqual(actual, expected, 'Engine limits differ between modes');
}

/** Starts the control-container sampler before the trial's first effect. */
export function begin(context: TrialContext) {
  const sampler = startSampler(context.transport);
  for (const control of context.controls) sampler.add(control.id);
  return { sampler, before: context.counts(), started: performance.now() };
}

/** Closes one trial: stops sampling, checks target requests and builds its measurement. */
export async function finish(
  context: TrialContext,
  opened: { sampler: Sampler; before: Counts; started: number },
  trial: { index: number; mode: Mode; engine: EngineFacts },
) {
  const turnaroundMs = performance.now() - opened.started;
  const sampled = await opened.sampler.stop();
  const requests = trialRequests(opened.before, context.counts());
  assert.equal(trial.engine.image, context.engineImage, 'Engine image differs between modes');
  assert(trial.engine.networks.includes(context.network), 'Engine is not on the target network');
  const engine = engineUsage(sampled.points.get(trial.engine.id) ?? []);
  const controls = Object.fromEntries(
    context.controls.map((control) => [control.role, controlUsage(sampled.points.get(control.id) ?? [])]),
  );
  const measure: TrialMeasure = {
    index: trial.index,
    mode: trial.mode,
    engineWallMs: wallMs(trial.engine),
    turnaroundMs,
    engineCpuMs: engine?.cpuMs ?? null,
    enginePeakMemoryBytes: engine?.peakMemoryBytes ?? null,
    controlCpuMs: controlTotal(controlRoles.map((role) => controls[role])),
  };
  return {
    measure,
    details: {
      limits: trial.engine.limits,
      requests,
      engineSamples: engine?.samples ?? 0,
      controls,
      sampleMisses: sampled.misses,
      samplesTruncated: sampled.truncated,
    },
  };
}
export type TrialRecord = Awaited<ReturnType<typeof finish>>;

/** Stops a sampler that a failed trial left running; its points are discarded. */
export async function abandon(sampler: Sampler) {
  try {
    await sampler.stop();
  } catch {
    /* The trial's own failure is the reported one. */
  }
}
