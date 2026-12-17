import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { IoPacer, ioPacer, PACED_IO_TASKS } from '../../src/io-pacing/index.js';
import { Boundary } from '../../src/staging/bounds.js';
import { ScanBoundary } from '../../src/staging/output-budget.js';
import { StagingError } from '../../src/staging/types.js';
import { OutputLifetime } from '../../src/collection/output/lifetime.js';
import { nodePorts } from '../../src/collection/output/ports.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

it('leaves two of the four default threads to the guard', () => {
  expect(PACED_IO_TASKS).toBe(2);
  expect(ioPacer.limit).toBe(PACED_IO_TASKS);
  for (const limit of [0, -1, 1.5, 65, Number.NaN]) expect(() => new IoPacer(limit)).toThrow(RangeError);
});

it('issues at most the limit at once and serves waiters first in, first out', async () => {
  const pacer = new IoPacer(2);
  const gates = [0, 1, 2, 3, 4].map(() => deferred<number>());
  const issued: number[] = [];
  const results = gates.map((gate, index) => pacer.run(() => { issued.push(index); return gate.promise; }));
  await flush();
  expect(issued).toEqual([0, 1]);
  expect(pacer.status()).toEqual({ active: 2, queued: 3 });
  gates[1]!.resolve(1); await flush();
  expect(issued).toEqual([0, 1, 2]);
  gates[0]!.resolve(0); gates[2]!.resolve(2); await flush();
  expect(issued).toEqual([0, 1, 2, 3, 4]);
  gates[3]!.resolve(3); gates[4]!.resolve(4);
  expect(await Promise.all(results)).toEqual([0, 1, 2, 3, 4]);
  expect(pacer.status()).toEqual({ active: 0, queued: 0 });
});

it('returns the permit after a rejection or a synchronous throw', async () => {
  const pacer = new IoPacer(1);
  await expect(pacer.run(() => Promise.reject(new Error('eio')))).rejects.toThrow('eio');
  await expect(pacer.run(() => { throw new Error('sync'); })).rejects.toThrow('sync');
  expect(pacer.status()).toEqual({ active: 0, queued: 0 });
  await expect(pacer.run(async () => 'next')).resolves.toBe('next');
});

it('issues nothing for an owner that stopped while it was queued', async () => {
  const pacer = new IoPacer(1);
  const held = deferred();
  const first = pacer.run(() => held.promise);
  let stopped = false;
  let issued = false;
  const queued = pacer.run(async () => { issued = true; }, { admit: () => { if (stopped) throw new Error('cancelled'); } });
  const after = pacer.run(async () => 'after');
  stopped = true;
  held.resolve(); await first;
  await expect(queued).rejects.toThrow('cancelled');
  expect(issued).toBe(false);
  await expect(after).resolves.toBe('after');
  expect(pacer.status()).toEqual({ active: 0, queued: 0 });
});

it('paces staging file operations but never the guard scan boundary', async () => {
  const held = [deferred(), deferred()];
  const occupying = held.map((gate) => ioPacer.run(() => gate.promise));
  const staging = new Boundary({ deadline: performance.now() + 5_000 });
  const scan = new ScanBoundary({ deadline: performance.now() + 5_000 });
  let stagingIssued = false;
  const staged = staging.io(async () => { stagingIssued = true; return 'staged'; });
  await expect(scan.io(async () => 'scanned')).resolves.toBe('scanned');
  await flush();
  expect(stagingIssued).toBe(false);
  held[0]!.resolve();
  await expect(staged).resolves.toBe('staged');
  held[1]!.resolve(); await Promise.all(occupying);
  staging.dispose(); scan.dispose();
});

it('a staging operation cancelled while queued fails at once and is never issued', async () => {
  const held = [deferred(), deferred()];
  const occupying = held.map((gate) => ioPacer.run(() => gate.promise));
  const controller = new AbortController();
  const staging = new Boundary({ deadline: performance.now() + 5_000, signal: controller.signal });
  let issued = false;
  const staged = staging.io(async () => { issued = true; });
  controller.abort();
  await expect(staged).rejects.toEqual(new StagingError('cancelled'));
  held.forEach((gate) => gate.resolve()); await Promise.all(occupying);
  await staging.drain();
  expect(issued).toBe(false);
  expect(ioPacer.status()).toEqual({ active: 0, queued: 0 });
  staging.dispose();
});

it('collection reads share the same paced threads as staging', async () => {
  const held = [deferred(), deferred()];
  const occupying = held.map((gate) => ioPacer.run(() => gate.promise));
  const lifetime = new OutputLifetime(nodePorts, () => undefined);
  let issued = false;
  const read = lifetime.io(async () => { issued = true; return 7; });
  await flush();
  expect(issued).toBe(false);
  expect(ioPacer.status()).toEqual({ active: 2, queued: 1 });
  held[1]!.resolve();
  await expect(read).resolves.toBe(7);
  held[0]!.resolve(); await Promise.all(occupying);
});

it('a stopped owner returns its permit while its original stays pending', async () => {
  const pacer = new IoPacer(1);
  const controller = new AbortController();
  const hung = deferred();
  const original = pacer.run(() => hung.promise, { signal: controller.signal });
  const next = pacer.run(async () => 'next');
  await flush();
  expect(pacer.status()).toEqual({ active: 1, queued: 1 });
  controller.abort();
  await expect(next).resolves.toBe('next');
  hung.resolve(); await original;
  expect(pacer.status()).toEqual({ active: 0, queued: 0 });
});

it('a queued owner that stops leaves the queue at once with its own failure', async () => {
  const pacer = new IoPacer(1);
  const held = deferred();
  const first = pacer.run(() => held.promise);
  const controller = new AbortController();
  const state: { failure?: Error } = {};
  const queued = pacer.run(async () => 'never', { signal: controller.signal, admit: () => { if (state.failure) throw state.failure; } });
  state.failure = new Error('deadline'); controller.abort();
  await expect(queued).rejects.toThrow('deadline');
  expect(pacer.status()).toEqual({ active: 1, queued: 0 });
  await expect(pacer.run(async () => 'x', { signal: controller.signal })).rejects.toThrow('aborted');
  held.resolve(); await first;
  expect(pacer.status()).toEqual({ active: 0, queued: 0 });
});
