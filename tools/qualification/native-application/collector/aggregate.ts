/**
 * Export-on against export-off, with the `telemetry` profile's order, target and aggregation
 * (decision 045's consequence; `telemetry/compare.ts`): two warm-ups, four balanced pairs, and the
 * sum of paired on times over the sum of paired off times at most 5% above. A miss is reported
 * with every pair, never retried or raised.
 */
import assert from 'node:assert/strict';
import { modes } from '../telemetry/config.js';
import type { Mode } from '../telemetry/config.js';
export { modes };
export type { Mode };
export const warmups = 2;
export const targetPercent = 5;
export interface CollectorTrial {
  readonly index: number;
  readonly mode: Mode;
  readonly engineWallMs: number;
  readonly turnaroundMs: number;
  /** Summed CPU of the trial stack's frontend, backend and agent; null when not sampled. */
  readonly controlCpuMs: number | null;
}
type Metric = 'engineWallMs' | 'turnaroundMs';
export const aggregation =
  'sum of four paired export-on times divided by sum of paired export-off times; first two trials excluded as warm-up';

function percent(on: number, off: number): number {
  assert(off > 0);
  return (on / off - 1) * 100;
}
export function pairs(trials: readonly CollectorTrial[]) {
  assert.equal(trials.length, modes.length);
  trials.forEach((trial, index) => {
    assert.equal(trial.index, index);
    assert.equal(trial.mode, modes[index]);
  });
  const result = [];
  for (let index = warmups; index < trials.length; index += 2) {
    const pair = trials.slice(index, index + 2);
    const off = pair.find((trial) => trial.mode === 'off');
    const on = pair.find((trial) => trial.mode === 'on');
    assert(off && on);
    result.push({ indices: [index, index + 1] as const, off, on });
  }
  return result;
}
function sumRatio(rows: ReturnType<typeof pairs>, metric: Metric) {
  const offMs = rows.reduce((sum, row) => sum + row.off[metric], 0);
  const onMs = rows.reduce((sum, row) => sum + row.on[metric], 0);
  const additionalPercent = percent(onMs, offMs);
  return {
    offMs,
    onMs,
    additionalPercent,
    pairs: rows.map((row) => percent(row.on[metric], row.off[metric])),
    targetMet: additionalPercent <= targetPercent,
  };
}
function controlCpu(rows: ReturnType<typeof pairs>) {
  const values = rows.map((row) =>
    row.on.controlCpuMs === null || row.off.controlCpuMs === null ? null : row.on.controlCpuMs - row.off.controlCpuMs,
  );
  return { additionalMsPerPair: values, reportOnly: true };
}

/**
 * Gated: engine wall (the measured load must not slow down, as in `telemetry`) and turnaround
 * (create to settled run, which crosses every request, call and log path export observes).
 * Control-container CPU is reported only.
 */
export function comparison(trials: readonly CollectorTrial[]) {
  const rows = pairs(trials);
  const engineWall = sumRatio(rows, 'engineWallMs');
  const turnaround = sumRatio(rows, 'turnaroundMs');
  return {
    pairs: rows.map((row) => row.indices),
    engineWall,
    turnaround,
    controlCpu: controlCpu(rows),
    targetPercent,
    targetMet: engineWall.targetMet && turnaround.targetMet,
    aggregation,
  };
}
export type Comparison = ReturnType<typeof comparison>;

export const degradedCases = ['paused', 'stopped'] as const;
export type DegradedCase = (typeof degradedCases)[number];
export interface DegradedTrial {
  readonly case: DegradedCase;
  readonly engineWallMs: number;
  readonly turnaroundMs: number;
  /** Fixed export diagnostics seen in the trial stack's backend and agent logs. */
  readonly failureLines: number;
  readonly dropLines: number;
}

/**
 * A slow (paused) or absent (stopped) collector must not hold a run: each degraded run passes
 * (checked when it settles) within the same 5% of the slowest measured export-off trial, and the
 * services report the dropped data with their fixed lines. A paused collector with 16-record
 * queues must also fill a queue.
 */
export function degradedVerdict(trials: readonly CollectorTrial[], degraded: readonly DegradedTrial[]) {
  const off = pairs(trials).map((row) => row.off);
  const bound = (metric: Metric) => Math.max(...off.map((trial) => trial[metric])) * (1 + targetPercent / 100);
  const limits = { engineWallMs: bound('engineWallMs'), turnaroundMs: bound('turnaroundMs') };
  const cases = degradedCases.map((name) => {
    const trial = degraded.find((row) => row.case === name);
    assert(trial, 'Degraded trial missing');
    const problems = [
      ...(trial.engineWallMs > limits.engineWallMs ? ['engine-wall'] : []),
      ...(trial.turnaroundMs > limits.turnaroundMs ? ['turnaround'] : []),
      ...(trial.failureLines === 0 ? ['failure-unreported'] : []),
      ...(name === 'paused' && trial.dropLines === 0 ? ['queue-not-bounded'] : []),
    ];
    return { ...trial, problems };
  });
  return { limits, cases, passed: cases.every((row) => row.problems.length === 0) };
}
export type DegradedVerdict = ReturnType<typeof degradedVerdict>;
