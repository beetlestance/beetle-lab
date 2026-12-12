import { expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openJournal } from '../../src/journal/index.js';
import { StorageLatency } from '../../src/journal/storage-latency.js';
import { journalFixture } from './fixtures.js';

const fixture = journalFixture();
/** Structured diagnostics only; Node's own warnings share stderr. */
const lines = (sink: { mock: { calls: unknown[][] } }) =>
  sink.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

it('keeps a rolling p50/p99/max and the slowest operation kind over five minutes', () => {
  let now = 0;
  const latency = new StorageLatency('journal', () => now);
  expect(latency.snapshot()).toEqual({ samples: 0, p50Ms: null, p99Ms: null, maxMs: null, slowestOperation: null });
  expect(latency.failure()).toEqual({ lastCompletedAgoMs: null, p99Ms: null });
  for (let index = 1; index <= 100; index++) {
    const sentAt = now;
    now += index === 100 ? 900 : 10;
    latency.completed(index === 100 ? 'cancel' : 'read', sentAt);
  }
  expect(latency.snapshot()).toEqual({ samples: 100, p50Ms: 10, p99Ms: 10, maxMs: 900, slowestOperation: 'cancel' });
  // A queued operation is timed from the previous completion, not from when it was posted.
  const queued = now - 5000;
  now += 20;
  latency.completed('read', queued);
  expect(latency.snapshot().maxMs).toBe(900);
  now += 300_001;
  expect(latency.snapshot()).toMatchObject({ samples: 0, p99Ms: null });
  expect(latency.failure()).toEqual({ lastCompletedAgoMs: 300_001, p99Ms: null });
});

it('logs storage_slow with fixed fields only and at most once a minute', () => {
  let now = 0;
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const latency = new StorageLatency('journal', () => now);
    for (const ms of [1000, 1200, 3000]) {
      const sentAt = now;
      now += ms;
      latency.completed('cancel', sentAt);
    }
    now += 60_000;
    latency.completed('offer', now - 1500);
    expect(lines(sink)).toEqual([
      { component: 'journal', event: 'storage_slow', operation: 'cancel', ms: 1200, p99Ms: 1200 },
      { component: 'journal', event: 'storage_slow', operation: 'offer', ms: 1500, p99Ms: 3000 },
    ]);
  } finally {
    sink.mockRestore();
  }
});

it('a broken log sink cannot interrupt a completion', () => {
  let now = 0;
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => {
    throw new Error('broken diagnostic sink');
  });
  try {
    const latency = new StorageLatency('journal', () => now);
    now = 2000;
    expect(() => latency.completed('cancel', 0)).not.toThrow();
    expect(latency.snapshot().p99Ms).toBe(2000);
  } finally {
    sink.mockRestore();
  }
});

it('an injected-delay worker produces storage_slow and the p99 fields without changing failure', async () => {
  const path = fixture.path();
  const entry = join(dirname(fileURLToPath(fixture.workerUrl())), 'slow-authority.mjs');
  await writeFile(
    entry,
    `import {parentPort} from 'node:worker_threads';
    const on = parentPort.on.bind(parentPort);
    parentPort.on = (event, listener) => on(event, event === 'message' ? command => {
      if (command.kind === 'authority') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
      listener(command);
    } : listener);
    await import(${JSON.stringify(fixture.workerUrl().href)});`,
  );
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const journal = await openJournal({ path, workerUrl: pathToFileURL(entry) });
  try {
    await expect(journal.journalAuthority()).resolves.toMatch(/^[0-9a-f-]{36}$/);
    await journal.journalAuthority();
    expect(journal.storageStatus()).toBe('ready');
    const slow = lines(sink).filter((line) => line.event === 'storage_slow');
    expect(slow).toHaveLength(1);
    expect(Object.keys(slow[0]!).sort()).toEqual(['component', 'event', 'ms', 'operation', 'p99Ms']);
    expect(slow[0]).toMatchObject({ component: 'journal', operation: 'authority' });
    expect(slow[0]!.ms).toBeGreaterThan(1000);
    expect(slow[0]!.p99Ms).toBeGreaterThan(1000);
    expect(JSON.stringify(sink.mock.calls)).not.toContain(path);
    expect(journal.storageLatency()).toMatchObject({ samples: 2, slowestOperation: 'authority' });
    expect(journal.storageLatency().p99Ms).toBeGreaterThan(1000);
  } finally {
    sink.mockRestore();
    await journal.abort();
  }
}, 15000);

it('worker_failed names how long since the last completion and the recent p99', async () => {
  const entry = join(dirname(fileURLToPath(fixture.workerUrl())), 'answer-once.mjs');
  await writeFile(
    entry,
    `import {parentPort} from 'node:worker_threads';
    parentPort.on('message', command => {
      if (command.id === 1) parentPort.postMessage({kind:'result',id:1,ok:true,value:'33333333-3333-4333-8333-333333333333'});
    }); parentPort.postMessage({kind:'ready'});`,
  );
  const journal = await openJournal({ path: fixture.path(), workerUrl: pathToFileURL(entry) });
  await journal.journalAuthority();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const stalled = expect(journal.journalAuthority()).rejects.toMatchObject({ code: 'unavailable' });
    await vi.advanceTimersByTimeAsync(5001);
    await stalled;
    const [failure] = lines(sink);
    expect(Object.keys(failure!).sort()).toEqual([
      'code',
      'component',
      'event',
      'lastCompletedAgoMs',
      'operation',
      'p99Ms',
      'pending',
      'reason',
    ]);
    expect(failure).toMatchObject({ event: 'worker_failed', reason: 'progress_timeout', operation: 'authority' });
    expect(failure!.lastCompletedAgoMs).toEqual(expect.any(Number));
    expect(failure!.p99Ms).toEqual(expect.any(Number));
  } finally {
    sink.mockRestore();
    vi.useRealTimers();
    await journal.abort();
  }
});
