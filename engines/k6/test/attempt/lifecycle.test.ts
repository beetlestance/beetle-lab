import { fixture, native, resetNative } from './fixtures.js';
import { syntheticInstalledIdentity } from '../staged-input/fixtures.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runAttempt } from '../../wrapper/attempt/attempt.js';
import { runCompiledK6 } from '../../wrapper/execution/index.js';

const cleanups: (() => Promise<void>)[] = [];
beforeEach(resetNative);
afterEach(async () => { vi.useRealTimers(); await Promise.all(cleanups.splice(0).map(clean => clean())); });
async function setup() { const value = await fixture(); cleanups.push(value.cleanup); return value; }
// Reaching the build is real staging I/O (over 1 s on a loaded host), not a latency check:
// the phase limits here are 5 s, or held still by a controlled clock.
const building = { timeout: 5000 };
function deferred() {
  let resolve!: () => void;
  return { promise: new Promise<void>(yes => { resolve = yes; }), resolve: () => resolve() };
}
it('concurrent reentry never launches another invocation', async () => {
  const f = await setup(); const build = deferred(); native.blockBuild = build.promise;
  const first = f.run(); await vi.waitFor(() => expect(native.built).toBeDefined(), building);
  const second = await f.run(); expect(second.ok).toBe(false); expect(native.calls).toBe(0);
  build.resolve(); expect((await first).ok).toBe(true); expect(native.calls).toBe(1);
});
it('parent cancellation fences a late successful original build and awaits it', async () => {
  const f = await setup(); const build = deferred(); native.blockBuild = build.promise;
  let settled = false; const running = f.run().then(result => { settled = true; return result; });
  await vi.waitFor(() => expect(native.built).toBeDefined(), building);
  f.controller.abort(); f.controller.abort(); await Promise.resolve(); expect(settled).toBe(false);
  build.resolve(); const result = await running;
  expect(result.reason).toBe('cancelled'); expect(result.result).toBeNull(); expect(result.quiescence.execution).toBe('confirmed');
  expect(native.calls).toBe(0);
});
it('prepare phase expiry preserves original build ownership with no late target start', async () => {
  const f = await setup(); const prepareMs = f.manifest.phases.find(phase => phase.phase === 'prepare')!.timeoutMs;
  // Monotonic time holds still until the build is held, then passes the prepare limit. A real
  // 30 ms limit also bounded the phase event's durable write before the build, so a slow host
  // expired prepare before the build began and the build was never reached.
  let mono = performance.now(); f.clock.monotonic = () => mono;
  let attempt!: AbortSignal;
  const build = deferred(); native.blockBuild = build.promise;
  const running = f.run({}, { execute: options => { attempt = options.signal!; return runCompiledK6(options); } });
  await vi.waitFor(() => expect(native.built).toBeDefined(), building);
  // Release the build only once the attempt's own fence has fenced the expired phase.
  mono += prepareMs + 1;
  await new Promise<void>(resolve => { if (attempt.aborted) resolve(); else attempt.addEventListener('abort', () => resolve(), { once: true }); });
  build.resolve();
  const result = await running; expect(result.reason).toBe('deadline'); expect(native.calls).toBe(0); expect(result.result).toBeNull();
});
it('sticky wall rollback fences later phase work', async () => {
  const f = await setup(); const original = f.clock.wall; let rollback = false;
  f.clock.wall = () => original() - Number(rollback);
  const result = await f.run({ onEvent: async event => { if (event.kind === 'phase.finished') rollback = true; } });
  expect(result.reason).toBe('clock'); expect(native.calls).toBe(0); expect(result.result).toBeNull();
});
it('retains late native stop facts but a failed original close prevents publication', async () => {
  const f = await setup(); native.closeFails = true;
  const result = await f.run();
  expect(result.reason).toBe('cleanup'); expect(result.execution?.process?.state).toBe('stopped');
  expect(result.quiescence.execution).toBe('failed'); expect(result.result).toBeNull(); expect(native.closes).toBe(1);
  expect(JSON.stringify(result)).not.toContain('SECRET_CLOSE_ERROR');
});
it('retains real build failure with no invented process, collection or assertion counts', async () => {
  const f = await setup(); native.buildFails = true; const phases: string[] = [];
  const result = await f.run({ onEvent: async event => { if (event.kind === 'phase.started') phases.push(event.phase); } });
  expect(result.ok).toBe(false); expect(result.execution).toMatchObject({ ok: false, code: 'build', process: null });
  expect(result.result).toBeNull(); expect(native.calls).toBe(0); expect(phases).toEqual(['validate', 'prepare']);
  expect(JSON.stringify(result)).not.toContain('SECRET_OS_ERROR');
});
it('a pending original native close prevents seal and remains owned', async () => {
  const f = await setup(); const close = deferred(); native.blockClose = close.promise;
  let settled = false; const running = f.run().then(value => { settled = true; return value; });
  await vi.waitFor(() => expect(native.closes).toBe(1));
  expect(settled).toBe(false); await expect(readFile(join(f.outputRoot, 'engine-result.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  close.resolve(); expect((await running).ok).toBe(true);
});
it('captures heartbeat cancellation while the actual original native cleanup remains pending', async () => {
  const f = await setup();
  for (const phase of f.manifest.phases) phase.timeoutMs = 60_000;
  f.offer.installedIdentity = syntheticInstalledIdentity(f.manifest);
  await f.save(); vi.useFakeTimers();
  const close = deferred(); native.blockClose = close.promise;
  let settled = false; const running = f.run().then(value => { settled = true; return value; });
  await vi.waitFor(() => expect(native.closes).toBe(1)); f.controller.abort();
  await vi.advanceTimersByTimeAsync(6000); expect(settled).toBe(false);
  close.resolve(); const result = await running;
  expect(result.reason).toBe('cancelled'); expect(result.result).toBeNull(); expect(native.calls).toBe(1);
  const before = await readFile(join(f.outputRoot, 'control.ndjson'), 'utf8');
  await vi.advanceTimersByTimeAsync(10_000); expect(await readFile(join(f.outputRoot, 'control.ndjson'), 'utf8')).toBe(before);
});
it('a timed-out original notification must quiesce before an eligible seal', async () => {
  const f = await setup(); const notification = deferred(); let calls = 0;
  let settled = false; const abort = deferred();
  const running = f.run({ onEvent: async (_event, signal) => {
    calls++; signal.addEventListener('abort', () => abort.resolve()); await notification.promise;
  } }).then(value => { settled = true; return value; });
  // The 1 s notification bound starts only after setup and the first event; a 2 s wall cap on
  // the whole path failed on a loaded host. Wait for the abort itself.
  await abort.promise;
  expect(settled).toBe(false); expect(calls).toBe(1);
  await expect(readFile(join(f.outputRoot, 'engine-result.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  notification.resolve(); const result = await running;
  expect(result.publication?.ok).toBe(true); expect(result.notifications).toBe('disabled'); expect(result.ok).toBe(false);
});
it('preserves a known published seal when terminal notification rejects', async () => {
  const f = await setup();
  const result = await f.run({ onEvent: async event => { if (event.kind === 'engine.result') throw new Error('SECRET_TRANSPORT'); } });
  expect(result.ok).toBe(false); expect(result.reason).toBe('notification'); expect(result.publication?.ok).toBe(true);
  expect(JSON.parse(await readFile(join(f.outputRoot, 'engine-result.json'), 'utf8'))).toEqual(result.result);
});
it('does not infer a stopped process from a successful void close', async () => {
  const f = await setup();
  const result = await runAttempt(f.options, { clock: f.clock, execute: options => {
    const actual = runCompiledK6(options);
    const final = actual.final.then(receipt => ({ ...receipt, ok: false as const, code: 'native' as const,
      process: receipt.process ? { ...receipt.process, state: 'unknown' as const, groupAbsent: false, quiescent: false } : null }));
    return { ...actual, final };
  } });
  expect(result.ok).toBe(false); expect(result.result).toBeNull(); expect(result.reason).toBe('mapping');
  expect(result.execution?.process?.state).toBe('unknown');
});
it('retains native output_limit without masking it as an extra wrapper crash', async () => {
  const f = await setup();
  const result = await runAttempt(f.options, { clock: f.clock, execute: options => {
    const actual = runCompiledK6(options);
    const final = actual.final.then(receipt => ({ ...receipt, ok: false as const, code: 'native' as const,
      process: receipt.process ? { ...receipt.process, cause: 'metric_limit' as const, collection: 'partial' as const } : null }));
    return { ...actual, final };
  } });
  expect(result.ok).toBe(false); expect(result.result?.execution).toMatchObject({ status: 'error', reason: 'output_limit' });
  expect(result.result?.outcome).toBe('inconclusive');
});
