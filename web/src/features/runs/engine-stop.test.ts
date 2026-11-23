import { expect, it } from 'vitest';
import { engineStop, engineStopSentence, engineStopTitle } from './engine-stop.js';
import type { RuntimeExit } from './timeline/projection.js';

const mib = 1024 * 1024;
const run = { reason: null, budget: { memoryBytes: 512 * mib } } as unknown as Parameters<typeof engineStop>[0];
const at = '2026-01-01T00:01:45.000Z';
const memory = (peakBytes: number | null) => ({ peakBytes, at });
const exit = (exitCode: number | null, oomKilled: boolean | null, reason: RuntimeExit['reason']): RuntimeExit => ({
  exitCode,
  oomKilled,
  reason,
  at,
});

it('confirms a memory stop from the agent exit record with budget and peak', () => {
  const stop = engineStop(run, { memory: memory(511 * mib), exit: exit(1, true, 'memory_limit') });
  expect(stop).toEqual({ kind: 'memory', confirmed: true, budgetBytes: 512 * mib, peakBytes: 511 * mib });
  expect(engineStopTitle(stop!)).toBe('k6 ran out of memory and was stopped');
  expect(engineStopSentence(stop!)).toMatch(/^The agent stopped k6 at the memory limit: peak .+ of its .+ budget\.$/);
});

it('confirms a memory stop from the run reason alone', () => {
  const stop = engineStop({ ...run, reason: 'memory_limit' } as typeof run, null);
  expect(stop).toMatchObject({ kind: 'memory', confirmed: true, peakBytes: null });
});

it('reports a peak at the budget as unconfirmed only while live figures are quiet', () => {
  const evidence = { memory: memory(510 * mib), exit: null };
  expect(engineStop(run, evidence)).toBeNull();
  const stop = engineStop(run, evidence, true);
  expect(stop).toMatchObject({ kind: 'memory', confirmed: false });
  expect(engineStopTitle(stop!)).toBe('k6 reached its memory limit');
  expect(engineStopSentence(stop!)).toMatch(/Waiting for the agent to confirm the stop\.$/);
});

it('does not treat a peak below the budget as a stop', () => {
  expect(engineStop(run, { memory: memory(300 * mib), exit: null }, true)).toBeNull();
});

it('does not count a threshold failure exit (99 without a reason) as an early stop', () => {
  expect(engineStop(run, { memory: memory(510 * mib), exit: exit(99, false, null) }, true)).toBeNull();
});

it('names another recorded exit reason', () => {
  const stop = engineStop(run, { memory: null, exit: exit(137, false, 'engine_crash') });
  expect(stop).toEqual({ kind: 'exited', exitCode: 137, reason: 'engine crash' });
  expect(engineStopSentence(stop!)).toBe('The engine exited with code 137: engine crash.');
});
