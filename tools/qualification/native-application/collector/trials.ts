/** The profile's run sequence: measured pairs, a canary run, then the slow and absent collector. */
import assert from 'node:assert/strict';
import { open as openFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { ProductContext } from '../overhead/product.js';
import { budgetLimits, productTrial } from '../overhead/product.js';
import { sameLimits } from '../overhead/trial.js';
import type { CollectorTrial, DegradedCase, DegradedTrial, Mode } from './aggregate.js';
import { modes } from './aggregate.js';
import { setCollector } from './collector.js';
import type { Expected } from './otlp.js';
import { readExport, services } from './otlp.js';
import { linkedAgentSpans } from './delivery.js';
import type { Stack } from './stack.js';
import { exportDiagnostics, lineCounts, recreateDegraded } from './stack.js';
/** As in the overhead profile: settlement work finishes before the next trial, in both modes. */
const settleMs = 2000;
export const maximumExportBytes = 64 * 1024 * 1024;

async function trial(context: ProductContext, index: number, limits: ReturnType<typeof budgetLimits> | undefined) {
  const record = await productTrial(context, index);
  const fixed = limits ?? budgetLimits(record.budget);
  sameLimits(record.details.limits, fixed);
  return { record, limits: fixed };
}
function measured(index: number, mode: Mode, record: Awaited<ReturnType<typeof productTrial>>): CollectorTrial {
  const { engineWallMs, turnaroundMs, controlCpuMs } = record.measure;
  return { index, mode, engineWallMs, turnaroundMs, controlCpuMs };
}

/**
 * Ten runs in `telemetry`'s order, each on the installation of its mode while the other idles.
 * The first run fixes the engine limits; every later run must use exactly those.
 */
export async function measure(stacks: Record<Mode, Stack>, checkpoint: (trials: readonly CollectorTrial[]) => void) {
  const trials: CollectorTrial[] = [];
  let limits: ReturnType<typeof budgetLimits> | undefined;
  for (const [index, mode] of modes.entries()) {
    if (index > 0) await delay(settleMs);
    const done = await trial(stacks[mode].context, index, limits);
    limits = done.limits;
    trials.push(measured(index, mode, done.record));
    checkpoint(trials);
  }
  return { trials, limits: limits! };
}

/** Bounded read of the collector's file; a missing file is empty, a larger one fails the profile. */
export async function readExportFile(path: string): Promise<string> {
  let handle;
  try {
    handle = await openFile(path, 'r');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
  try {
    const { size } = await handle.stat();
    assert(size <= maximumExportBytes, 'Export file bound');
    const buffer = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** All three signals from the services that must send them, and one call traced across both. */
function covered(content: string, expected: Expected): boolean {
  const received = readExport(content, expected);
  const both = services.every(
    (service) => received.counts[service].metricPoints > 0 && received.counts[service].serverSpans > 0,
  );
  const logs = services.some((service) => received.counts[service].logRecords > 0);
  return both && logs && linkedAgentSpans(received) > 0;
}
/**
 * Waits for the healthy collector to hold every signal. Log records come from the services'
 * fixed-code lines; on a clean stack the first is the agent's runtime reaper pass, at most 60 s
 * after a run settles, so the bound is 150 s.
 */
export async function awaitCoverage(path: string, expected: Expected): Promise<{ waitedMs: number }> {
  const started = performance.now();
  while (performance.now() - started < 150000) {
    if (covered(await readExportFile(path), expected)) return { waitedMs: Math.round(performance.now() - started) };
    await delay(5000);
  }
  return { waitedMs: Math.round(performance.now() - started) };
}

/** While the collector is healthy, the exporting stack must not have dropped anything. */
export function healthyDiagnostics(stack: Stack) {
  const ids = (['backend', 'agent'] as const).map((role) => stack.f.compose('ps', '-q', role));
  return lineCounts(ids.map((id) => stack.f.logs(id)));
}

/**
 * Pauses (slow: connections accepted, never answered) or stops (absent: the name no longer
 * resolves) the collector, restarts the exporting stack's services with 16-record queues, and
 * runs the same workload. The run must settle as passed; the services must report the loss.
 */
export async function degradedTrial(input: {
  stack: Stack;
  collector: string;
  name: DegradedCase;
  index: number;
  limits: ReturnType<typeof budgetLimits>;
}): Promise<DegradedTrial> {
  const { stack, collector, name, index, limits } = input;
  await setCollector(stack.f.context, collector, name === 'paused' ? 'pause' : 'stop');
  const restarted = await recreateDegraded(stack);
  const done = await trial(restarted.context, index, limits);
  const lines = await exportDiagnostics(restarted.f, 30000, name === 'paused');
  if (name === 'paused') await setCollector(stack.f.context, collector, 'unpause');
  const { engineWallMs, turnaroundMs } = done.record.measure;
  return { case: name, engineWallMs, turnaroundMs, ...lines };
}
