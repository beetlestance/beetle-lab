import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fixture, native, resetNative } from './fixtures.js';
import { reserveOutput, phaseReservation } from '../../wrapper/attempt/reservation.js';
import * as targetSampling from '../../wrapper/target-sampling/index.js';
import { now } from '../staged-input/fixtures.js';
import type { SuiteConfig } from '../../compiler/suite/index.js';
const cleanups: (() => Promise<void>)[] = [];
beforeEach(resetNative);
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(cleanups.splice(0).map(clean => clean())); });
async function setup() {
  const f = await fixture();cleanups.push(f.cleanup);
  (f.offer.config as SuiteConfig).targetSampling = { path: '/stats', intervalMs: 1000, timeoutMs: 100, cooldownMs: 0,
    units:{rss:'bytes',cpuPercent:'percent','gc.count':'count','gc.totalMs':'milliseconds','gc.maxMs':'milliseconds','gc.avgMs':'milliseconds'} };
  await f.save();return f;
}
it('publishes target observations as a separately scoped, hash-bound artifact under admitted output', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ rss: 1234, cpuPercent: 5, gc: {count: 2, totalMs: 7, maxMs: 4, avgMs: 3.5} })));
  native.withDispatch = true;
  const f = await setup();const result = await f.run();expect(result.ok).toBe(true);expect(native.calls).toBe(1);
  const artifact = result.result!.artifacts.find(a => a.kind === 'target-runtime');expect(artifact).toBeDefined();
  const bytes = await readFile(join(f.outputRoot, artifact!.relativePath));expect(bytes.length).toBe(artifact!.bytes);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(artifact!.sha256);
  const report = JSON.parse(bytes.toString()) as {scope: string; samples: {phase: string; values: {rss: number; heapAlloc: null}}[]};
  expect(report.scope).toBe('target-reported');expect(report.samples[0]).toMatchObject({ phase: 'before', values: { rss: 1234, heapAlloc: null } });
  expect(report).toMatchObject({requestSpan:{firstDispatchMs:now,lastCompletionMs:now}});
  expect(report).toMatchObject({units:{rss:'bytes','gc.totalMs':'milliseconds'}});
  expect(report.samples[0]).toMatchObject({values:{'gc.totalMs':7,'gc.maxMs':4,'gc.avgMs':3.5}});
  const performance = result.result!.artifacts.find(a => a.kind === 'performance-report')!;
  const text = await readFile(join(f.outputRoot, performance.relativePath), 'utf8');
  expect(text).toContain('[Target runtime observations]');expect(text).toContain('Target cumulative GC time (ms): baseline=7.00');
  expect(fetch).toHaveBeenCalledWith(new URL('https://example.invalid/api/stats'), expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
  const published = JSON.parse(await readFile(join(f.outputRoot, 'engine-result.json'), 'utf8')) as {artifacts: unknown[]};
  expect(published.artifacts).toContainEqual(artifact);expect((await lstat(join(f.outputRoot, artifact!.relativePath))).mode & 0o777).toBe(0o600);
});
it('keeps target HTTP failures advisory without fabricating sensor values', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('private body', { status: 503 }));
  const f = await setup();const result = await f.run();expect(result.ok).toBe(true);
  const artifact = result.result!.artifacts.find(a => a.kind === 'target-runtime')!;
  const text = await readFile(join(f.outputRoot, artifact.relativePath), 'utf8');
  expect(text).toContain('"status":"unavailable"');expect(text).toContain('"rss":null');expect(text).not.toContain('private body');
});
it('reserves target bytes from existing partitions and rejects insufficient collection space', async () => {
  const f = await setup();const total = f.offer.budget.outputBytes;const plain = reserveOutput(total);const sampled = reserveOutput(total, true);
  expect(sampled.target).toBe(1048576);expect(plain.target).toBe(0);
  expect(sampled.control + sampled.numeric + sampled.warnings + sampled.diagnostics + sampled.nativeLog + sampled.result + sampled.execution + sampled.target + sampled.reports).toBeLessThanOrEqual(total);
  expect(sampled.build).toBeLessThan(plain.build);
  expect(phaseReservation(sampled, f.manifest).historyCollect).toBe(524288);
  f.manifest.phases.find(phase => phase.phase === 'collect')!.outputBytes = 3 * 1048576;
  expect(() => phaseReservation(sampled, f.manifest)).toThrow('output_limit');
});

it('starts collection with a fresh timestamp after nonzero target cooldown', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"rss":1234}'));
  const actual = targetSampling.startTargetSampling;
  vi.spyOn(targetSampling, 'startTargetSampling').mockImplementation(async options => {
    const owner = await actual(options);
    return { recent: (limit: number) => owner.recent(limit),
      finish: async () => { const report = await owner.finish(); native.wallOffset = 100; return report; },
      close: () => owner.close() };
  });
  const f = await setup();(f.offer.config as SuiteConfig).targetSampling!.cooldownMs = 25;await f.save();
  expect((await f.run()).ok).toBe(true);
  const events = (await readFile(join(f.outputRoot, 'control.ndjson'), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as {kind: string; phase: string; observedAt: string});
  const finish = events.find(event => event.phase === 'execute' && event.kind === 'phase.finished')!;
  const collect = events.find(event => event.phase === 'collect' && event.kind === 'phase.started')!;
  expect(Date.parse(collect.observedAt)).toBeGreaterThanOrEqual(Date.parse(finish.observedAt));
  expect(Date.parse(collect.observedAt)).toBe(now + 100);
});
