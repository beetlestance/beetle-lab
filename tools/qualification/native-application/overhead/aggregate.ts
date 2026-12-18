import assert from 'node:assert/strict';
import { baseline, limits, verdict } from './limits.js';
/**
 * Two warm-ups (one per mode), then six pairs in ABBA order so neither mode always runs
 * first or always follows the same mode. Product goes first so the bare trials can copy
 * the limits the product applied to its own engine container.
 */
export const modes = [
  'product',
  'bare',
  'bare',
  'product',
  'product',
  'bare',
  'bare',
  'product',
  'product',
  'bare',
  'bare',
  'product',
  'product',
  'bare',
] as const;
export type Mode = (typeof modes)[number];
export const warmups = 2;
export const pairCount = (modes.length - warmups) / 2;
export const controlRoles = ['frontend', 'backend', 'agent'] as const;
export type ControlRole = (typeof controlRoles)[number];

/** One trial's measurements; null means the sampler did not observe it, never zero. */
export interface TrialMeasure {
  readonly index: number;
  readonly mode: Mode;
  readonly engineWallMs: number;
  readonly turnaroundMs: number;
  readonly engineCpuMs: number | null;
  readonly enginePeakMemoryBytes: number | null;
  readonly controlCpuMs: number | null;
}
export interface Spread {
  readonly pairs: number;
  readonly median: number;
  readonly min: number;
  readonly max: number;
}
type Metric = 'engineWallMs' | 'turnaroundMs' | 'engineCpuMs' | 'enginePeakMemoryBytes' | 'controlCpuMs';

export function median(values: readonly number[]): number {
  assert(values.length > 0 && values.every((value) => Number.isFinite(value)));
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Median, min and max over the pairs that have a value; null below half of the pairs. */
export function spread(values: readonly (number | null)[]): Spread | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length * 2 < pairCount) return null;
  return { pairs: present.length, median: median(present), min: Math.min(...present), max: Math.max(...present) };
}

export function percent(product: number | null, bare: number | null): number | null {
  if (product === null || bare === null || bare <= 0) return null;
  return (product / bare - 1) * 100;
}
function difference(product: number | null, bare: number | null): number | null {
  return product === null || bare === null ? null : product - bare;
}

/** Checks the fixed order and returns the six measured pairs; warm-ups are excluded. */
export function pairs(trials: readonly TrialMeasure[]) {
  assert.equal(trials.length, modes.length);
  trials.forEach((trial, index) => {
    assert.equal(trial.index, index);
    assert.equal(trial.mode, modes[index]);
  });
  const result = [];
  for (let index = warmups; index < trials.length; index += 2) {
    const pair = trials.slice(index, index + 2);
    const product = pair.find((trial) => trial.mode === 'product');
    const bare = pair.find((trial) => trial.mode === 'bare');
    assert(product && bare);
    result.push({ indices: [index, index + 1] as const, product, bare });
  }
  return result;
}

function compare(rows: ReturnType<typeof pairs>, metric: Metric) {
  const ratios = rows.map((row) => percent(row.product[metric], row.bare[metric]));
  const differences = rows.map((row) => difference(row.product[metric], row.bare[metric]));
  const product = spread(rows.map((row) => row.product[metric]));
  return { additionalPercent: spread(ratios), additional: spread(differences), product };
}

const aggregation =
  'per pair: product/bare - 1 (percent), product - bare (absolute) and the product value; reported value is the ' +
  'median over the six ' +
  'ABBA pairs, with min and max; the two warm-up trials are excluded';

/**
 * Overhead of the product against bare k6 on the same image, limits, host and target, with
 * decision 070's verdict over the medians. `gate` stays false while the job is report-only.
 */
export function overhead(trials: readonly TrialMeasure[]) {
  const rows = pairs(trials);
  const wallProduct = rows.reduce((sum, row) => sum + row.product.engineWallMs, 0);
  const wallBare = rows.reduce((sum, row) => sum + row.bare.engineWallMs, 0);
  const engineWall = compare(rows, 'engineWallMs');
  const engineCpu = compare(rows, 'engineCpuMs');
  const enginePeakMemory = compare(rows, 'enginePeakMemoryBytes');
  const turnaround = compare(rows, 'turnaroundMs');
  return {
    pairs: rows.map((row) => ({
      indices: row.indices,
      engineWallPercent: percent(row.product.engineWallMs, row.bare.engineWallMs),
      engineCpuPercent: percent(row.product.engineCpuMs, row.bare.engineCpuMs),
      turnaroundPercent: percent(row.product.turnaroundMs, row.bare.turnaroundMs),
      controlCpuAdditionalMs: difference(row.product.controlCpuMs, row.bare.controlCpuMs),
    })),
    engineWall,
    engineCpu,
    enginePeakMemory,
    turnaround,
    controlCpu: compare(rows, 'controlCpuMs'),
    /** The telemetry profile's sum-ratio, kept only so the two aggregates can be compared. */
    engineWallSumPercent: percent(wallProduct, wallBare),
    aggregation,
    target: { decision: '070', limits, baseline },
    verdict: verdict({
      engineWallPercent: engineWall.additionalPercent?.median ?? null,
      turnaroundAdditionalMs: turnaround.additional?.median ?? null,
      engineCpuPercent: engineCpu.additionalPercent?.median ?? null,
      productEnginePeakMemoryBytes: enginePeakMemory.product?.median ?? null,
    }),
    gate: false,
  };
}
export type Overhead = ReturnType<typeof overhead>;
