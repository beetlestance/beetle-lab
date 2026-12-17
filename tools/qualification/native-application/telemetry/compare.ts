import assert from 'node:assert/strict';
import { record, counter } from '../../resources/values.js';
import { modes } from './config.js';
import type { Point } from './observe.js';
import { attemptVerdict, hostCheck, minimumCleanPairs } from './verdict.js';
function milliseconds(value: unknown, maximum = 10000) {
  assert(typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= maximum);
  return value;
}
/** The closed calibration record of one trial; the duration is the median of its three segments. */
function calibrationFacts(value: unknown) {
  const row = record(value);
  assert(Array.isArray(row.segmentsMs) && row.segmentsMs.length === 3);
  const segmentsMs = row.segmentsMs.map((segment) => milliseconds(segment));
  const durationMs = milliseconds(row.durationMs);
  assert.equal(durationMs, [...segmentsMs].sort((a, b) => a - b)[1]);
  const threadCpuMs = row.threadCpuMs === null ? null : milliseconds(row.threadCpuMs, 60000);
  return { durationMs, segmentsMs, threadCpuMs };
}
function steal(value: unknown) {
  return value === null ? null : counter(value);
}
function trialFacts(value: unknown, index: number, points: readonly Point[]) {
  const trial = record(value);
  assert.equal(trial.index, index);
  assert.equal(trial.mode, modes[index]);
  assert.equal(trial.warmup, index < 2);
  const wallMs = counter(trial.wallMs);
  assert(wallMs >= 1000 && wallMs < 60000);
  const final = record(trial.final);
  const numeric = record(final.numeric);
  assert.equal(numeric.requestCount, 4000);
  assert.equal(numeric.durationCount, 4000);
  assert.equal(final.completeness, 'complete');
  assert.equal(final.outcome, 'passed');
  const calibration = calibrationFacts(trial.calibration);
  const samples = points.filter((point) => point.index === index);
  assert(samples.length >= 2);
  const first = samples[0]!;
  const last = samples.at(-1)!;
  assert(last.at > first.at && last.cpuNanos >= first.cpuNanos);
  assert(
    samples.every(
      (point) => point.mode === modes[index] && point.memoryBytes <= 268435456 && point.summedRssBytes <= 268435456,
    ),
  );
  return {
    index,
    mode: modes[index],
    warmup: index < 2,
    wallMs,
    calibration,
    hostStealTicks: steal(trial.hostStealTicks),
    agent: {
      samples: samples.length,
      cpuOneCorePercent: (last.cpuNanos - first.cpuNanos) / ((last.at - first.at) * 10000),
      peakSummedRssBytes: Math.max(...samples.map((point) => point.summedRssBytes)),
      peakCgroupBytes: Math.max(...samples.map((point) => point.memoryBytes)),
    },
  };
}
export function comparison(input: unknown, points: readonly Point[]) {
  const report = record(input);
  assert.equal(report.status, 'passed');
  assert.equal(report.orderlyDrained, true);
  assert(Array.isArray(report.results) && report.results.length === modes.length);
  const trials = report.results.map((value, index) => trialFacts(value, index, points));
  const host = hostCheck(trials.map((trial) => ({ ...trial, calibrationMs: trial.calibration.durationMs })));
  const pairs = [];
  for (let index = 2; index < 10; index += 2) {
    const pair = trials.slice(index, index + 2);
    const off = pair.find((trial) => trial.mode === 'off')!;
    const on = pair.find((trial) => trial.mode === 'on')!;
    assert(off && on);
    const indices = pair.map((trial) => trial.index);
    pairs.push({
      indices,
      offMs: off.wallMs,
      onMs: on.wallMs,
      additionalWallPercent: (on.wallMs / off.wallMs - 1) * 100,
      // Decision 062 (amended): a pair holding a slow-host trial is set aside, not the attempt.
      clean: indices.every((trialIndex) => !host.slowIndices.includes(trialIndex)),
    });
  }
  const judged = pairs.filter((pair) => pair.clean);
  const offMs = judged.reduce((sum, pair) => sum + pair.offMs, 0);
  const onMs = judged.reduce((sum, pair) => sum + pair.onMs, 0);
  const enoughPairs = judged.length >= minimumCleanPairs;
  const additionalWallPercent = enoughPairs ? (onMs / offMs - 1) * 100 : null;
  const targetMet = additionalWallPercent !== null && additionalWallPercent <= 5;
  return {
    trials,
    pairs,
    cleanPairs: judged.length,
    minimumCleanPairs,
    offMs,
    onMs,
    additionalWallPercent,
    targetPercent: 5,
    targetMet,
    aggregation:
      'sum of clean paired on times divided by sum of clean paired off times; a pair with a slow-host trial is set aside; first two trials excluded as warm-up',
    host,
    verdict: attemptVerdict(targetMet, host.hostStable, enoughPairs),
  };
}
