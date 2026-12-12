import { expect, it, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StorageLatency } from '../../src/adapters/outbound/sqlite/storage-latency.js';
import { storageFixture } from './fixture.js';

const fixture = storageFixture();
/** Structured diagnostics only; Node's own warnings share stderr. */
const lines = (sink: { mock: { calls: unknown[][] } }) =>
  sink.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

it('keeps a rolling window, times queued work from the previous completion and rate-limits storage_slow', () => {
  let now = 0;
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const latency = new StorageLatency('metadata', () => now);
    for (const ms of [40, 1500, 2500]) {
      const sentAt = now;
      now += ms;
      latency.completed(ms === 40 ? 'listRuns' : 'runPin', sentAt);
    }
    now += 30;
    latency.completed('listRuns', 0);
    expect(latency.snapshot()).toEqual({ samples: 4, p50Ms: 40, p99Ms: 2500, maxMs: 2500, slowestOperation: 'runPin' });
    expect(lines(sink)).toEqual([
      { component: 'metadata', event: 'storage_slow', operation: 'runPin', ms: 1500, p99Ms: 1500 },
    ]);
    now += 300_001;
    expect(latency.snapshot()).toEqual({ samples: 0, p50Ms: null, p99Ms: null, maxMs: null, slowestOperation: null });
  } finally {
    sink.mockRestore();
  }
});

it('an injected-delay worker produces storage_slow and the p99 fields without changing failure', async () => {
  const entry = join(fixture.root(), 'slow-runtime.mjs');
  await writeFile(
    entry,
    `import {parentPort} from 'node:worker_threads';
    const on = parentPort.on.bind(parentPort);
    parentPort.on = (event, listener) => on(event, event === 'message' ? command => {
      if (command.kind === 'runtime') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);
      listener(command);
    } : listener);
    await import(${JSON.stringify(fixture.workerUrl().href)});`,
  );
  const path = fixture.path();
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const metadata = await fixture.open(path, { workerUrl: pathToFileURL(entry) });
  try {
    await metadata.updateRuntime(null);
    expect(metadata.storageStatus()).toBe('ready');
    const slow = lines(sink).filter((line) => line.event === 'storage_slow');
    expect(slow).toHaveLength(1);
    expect(Object.keys(slow[0]!).sort()).toEqual(['component', 'event', 'ms', 'operation', 'p99Ms']);
    expect(slow[0]).toMatchObject({ component: 'metadata', operation: 'runtime' });
    expect(slow[0]!.ms).toBeGreaterThan(1000);
    expect(slow[0]!.p99Ms).toBeGreaterThan(1000);
    expect(JSON.stringify(sink.mock.calls)).not.toContain(path);
    expect(metadata.storageLatency()).toMatchObject({ slowestOperation: 'runtime' });
    expect(metadata.storageLatency().p99Ms).toBeGreaterThan(1000);
  } finally {
    sink.mockRestore();
  }
}, 15000);

it('worker_failed names how long since the last completion and the recent p99', async () => {
  const entry = join(fixture.root(), 'answer-once.mjs');
  await writeFile(
    entry,
    `import {parentPort} from 'node:worker_threads';parentPort.on('message',command=>{
      if(command.messageId===1)parentPort.postMessage({kind:'result',messageId:1,ok:true,value:null});
    });parentPort.postMessage({kind:'ready'});`,
  );
  const metadata = await fixture.open(undefined, { workerUrl: pathToFileURL(entry) });
  await metadata.updateRuntime(null);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const sink = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const stalled = expect(metadata.updateRuntime(null)).rejects.toMatchObject({ code: 'unavailable' });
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
    expect(failure).toMatchObject({ component: 'metadata', reason: 'progress_timeout', operation: 'runtime' });
    expect(failure!.lastCompletedAgoMs).toEqual(expect.any(Number));
    expect(failure!.p99Ms).toEqual(expect.any(Number));
  } finally {
    sink.mockRestore();
    vi.useRealTimers();
  }
});
