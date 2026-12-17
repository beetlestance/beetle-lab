import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BridgeError, SyncBridge } from '../../../src/adapters/outbound/postgres/bridge.js';
import type { PostgresConnectionSettings } from '../../../src/adapters/outbound/postgres/bridge-protocol.js';
import { PostgresConnection } from '../../../src/adapters/outbound/postgres/connection.js';
import { workerBundle } from '../../../../tools/fixtures/worker-bundles.js';

/**
 * The bridge without a database: scripted helpers stand in for `postgres-helper.js`, so the
 * deadline, the heartbeat, a crashing helper and the heap limit are exercised exactly.
 */
const settings: PostgresConnectionSettings = {
  host: '127.0.0.1', port: 1, database: 'none', user: 'none', sslMode: 'disable', applicationName: 'bridge-test',
  statementTimeoutMs: 300, connectTimeoutMs: 300, lockKey: '1',
};
const prelude = `import { workerData } from 'node:worker_threads';
const { port, signal } = workerData; const flag = new Int32Array(signal);
const wake = (reply) => { port.postMessage(reply); Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); };
const beat = setInterval(() => Atomics.add(flag, 1, 1), 20);`;
const helpers: Record<string, string> = {
  echo: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', (r) => r.kind === 'close' ? (wake({ seq: r.seq, ok: true, rows: [], rowCount: 0 }), clearInterval(beat), port.close())
  : wake({ seq: r.seq, ok: true, rows: [{ text: r.text, values: r.values, idle: r.idle }], rowCount: 1 }));`,
  silent: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', () => undefined);`,
  wedged: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', () => { for (;;) {} });`,
  crash: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', () => { throw new Error('helper crashed'); });`,
  hungry: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
const kept = []; port.on('message', () => { for (;;) kept.push(new Array(1e5).fill(kept.length)); });`,
  refused: `${prelude}
wake({ seq: 0, ok: false, failure: { reason: 'owned' } }); clearInterval(beat); port.close();`,
  failing: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', (r) => wake({ seq: r.seq, ok: false, failure: { reason: 'sql', sqlstate: r.text, message: 'refused by trigger' } }));`,
  stale: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', (r) => wake({ seq: r.seq + 7, ok: true, rows: [], rowCount: 0 }));`,
  // A helper descheduled between setting SIGNAL and notifying: the first reply's notify lands
  // while the caller already waits for the second reply, which comes later.
  lateNotify: `${prelude}
wake({ seq: 0, ok: true, rows: [], rowCount: 0 });
port.on('message', (r) => {
  if (r.kind === 'close') return wake({ seq: r.seq, ok: true, rows: [], rowCount: 0 });
  if (r.seq === 2) return setTimeout(() => wake({ seq: r.seq, ok: true, rows: [{ seq: r.seq }], rowCount: 1 }), 400);
  port.postMessage({ seq: r.seq, ok: true, rows: [{ seq: r.seq }], rowCount: 1 }); Atomics.store(flag, 0, 1);
  setTimeout(() => Atomics.notify(flag, 0), 120);
});`,
};

let root = '';
const urls: Record<string, URL> = {};
let realHelper: URL;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'beetle-bridge-'));
  for (const [name, source] of Object.entries(helpers)) {
    const path = join(root, `${name}.mjs`);
    await writeFile(path, source);
    urls[name] = pathToFileURL(path);
  }
  realHelper = await workerBundle('postgresHelper', join(root, 'bundle'));
}, 20000);
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

const failure = (work: () => unknown): unknown => {
  try { work(); } catch (error) { return error; }
  throw new Error('expected a failure');
};

describe('the Atomics bridge', () => {
  it('answers synchronously, in order, with the idle flag', async () => {
    const bridge = new SyncBridge({ helperUrl: urls.echo!, settings });
    expect(bridge.query('SELECT $1', [7], true).rows).toEqual([{ text: 'SELECT $1', values: [7], idle: true }]);
    expect(bridge.query('SELECT 2', [], false).rows[0]).toMatchObject({ text: 'SELECT 2', idle: false });
    await bridge.close();
    expect(failure(() => bridge.query('SELECT 3', [], true))).toMatchObject({ failure: { reason: 'broken' } });
  });

  it('times out a helper that never answers, then stays broken', async () => {
    const bridge = new SyncBridge({ helperUrl: urls.silent!, settings });
    const started = performance.now();
    expect(failure(() => bridge.query('SELECT 1', [], true))).toMatchObject({ failure: { reason: 'timeout' } });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(bridge.open).toBe(false);
    await bridge.close();
  });

  it('notices a wedged helper by its stopped heartbeat before the deadline', async () => {
    const bridge = new SyncBridge({ helperUrl: urls.wedged!, settings: { ...settings, statementTimeoutMs: 20000 }, deadAfterMs: 300 });
    const started = performance.now();
    expect(failure(() => bridge.query('SELECT 1', [], true))).toMatchObject({ failure: { reason: 'helper_exit' } });
    expect(performance.now() - started).toBeLessThan(5000);
    await bridge.close();
  });

  it('reports a crashed helper as unavailable through the connection', async () => {
    const connection = new PostgresConnection({ helperUrl: urls.crash!, settings: { ...settings, statementTimeoutMs: 20000 }, deadAfterMs: 300 });
    expect(failure(() => connection.prepare('SELECT 1').get())).toMatchObject({ code: 'unavailable' });
    await connection.closed();
  });

  it('kills a helper over its heap limit and reports it unavailable', async () => {
    const connection = new PostgresConnection({ helperUrl: urls.hungry!, settings: { ...settings, statementTimeoutMs: 20000 }, heapMb: 16, deadAfterMs: 500 });
    expect(failure(() => connection.prepare('SELECT 1').all())).toMatchObject({ code: 'unavailable' });
    await connection.closed();
  });

  it('refuses to start the real helper when a process-wide heap flag overrides its limit', () => {
    // NODE_OPTIONS=--max-old-space-size replaces every worker's resourceLimits; 0 restores the default.
    setFlagsFromString('--max-old-space-size=1024');
    try {
      expect(failure(() => new SyncBridge({ helperUrl: realHelper, settings }))).toMatchObject({ failure: { reason: 'heap_limit' } });
    } finally {
      setFlagsFromString('--max-old-space-size=0');
    }
    expect(failure(() => new SyncBridge({ helperUrl: realHelper, settings }))).toMatchObject({ failure: { reason: 'connection' } });
  });

  it('maps a refused start to owned and a missing helper to unavailable', () => {
    expect(failure(() => new PostgresConnection({ helperUrl: urls.refused!, settings }))).toMatchObject({ code: 'owned' });
    expect(failure(() => new PostgresConnection({ helperUrl: pathToFileURL(join(root, 'missing.mjs')), settings, deadAfterMs: 300 })))
      .toMatchObject({ code: 'unavailable' });
  });

  it('keeps the session after a server refusal and maps it by SQLSTATE', async () => {
    const connection = new PostgresConnection({ helperUrl: urls.failing!, settings });
    const refused = failure(() => connection.prepare('23000').run());
    expect(refused).toMatchObject({ name: 'PostgresSqlError', failure: 'constraint', sqlstate: '23000', message: 'refused by trigger' });
    expect(failure(() => connection.prepare('22P02').run())).toMatchObject({ failure: 'constraint' });
    expect(failure(() => connection.prepare('40001').run())).toMatchObject({ code: 'unavailable' });
    expect(failure(() => connection.prepare('57P01').run())).toMatchObject({ code: 'unavailable' });
    await connection.closed();
  });

  it('refuses a reply for another request', async () => {
    const bridge = new SyncBridge({ helperUrl: urls.stale!, settings });
    expect(failure(() => bridge.query('SELECT 1', [], true))).toBeInstanceOf(BridgeError);
    expect(bridge.open).toBe(false);
    await bridge.close();
  });

  it('keeps waiting through a late notify for an earlier reply', async () => {
    const bridge = new SyncBridge({ helperUrl: urls.lateNotify!, settings });
    expect(bridge.query('SELECT 1', [], true).rows).toEqual([{ seq: 1 }]);
    expect(bridge.query('SELECT 2', [], true).rows).toEqual([{ seq: 2 }]);
    await bridge.close();
  });

  it('reports an unreachable server from the real helper as unavailable within the connect timeout', () => {
    const started = performance.now();
    expect(failure(() => new PostgresConnection({ helperUrl: realHelper, settings }))).toMatchObject({ code: 'unavailable' });
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
