import { describe, expect, it } from 'vitest';
import type { Offer } from '@beetle/contracts';
import { encodeJson } from '@beetle/contracts';
import type { Metadata } from '../../src/adapters/outbound/sqlite/index.js';
import type { EventBinding } from '../../src/ports/events.js';
import { observation, scope, seed, settingsFixture } from '../storage/fixture.js';
import { append, createSuite, request } from '../storage/suites-fixture.js';
import { runCommand, runOptions, runRequest } from '../storage/runs-fixture.js';
import { snapshotFor } from '../storage/execution-foundation-fixtures.js';
import { ack, request as eventRequest } from '../storage/events/fixtures.js';
import { grow, large } from '../storage/events/large-fixtures.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

// Plan P7: dispatch claims and event custody on each dialect (cases from
// storage/dispatch-transport.test.ts and storage/events/metadata.test.ts; their raw SQLite
// inspections stay there, the public results are checked here).
const authority = '33333333-3333-4333-8333-333333333333';
function options(outputBytes = 0) {
  const values = settingsFixture();
  values.chain.installation.values.pool.storageBytes = 1_000_000;
  values.runtime.pool.storageBytes = 2_000_000;
  if (outputBytes) {
    values.chain.installation.values.pool.outputBytes = outputBytes;
    values.chain.installation.values.perRunCeilings.outputBytes = outputBytes;
    values.runtime.pool.outputBytes = 2 * outputBytes;
    values.runtime.perRun.outputBytes = 2 * outputBytes;
  }
  return { installation: values.chain.installation, runtime: observation(values.runtime), ...runOptions() };
}
function nodes(input: unknown): number {
  const pending = [input];
  let count = 0;
  while (pending.length) {
    const value = pending.pop();
    count++;
    if (value !== null && typeof value === 'object') pending.push(...Object.values(value));
  }
  return count;
}
function nodeConfig(original: Offer): Offer['config'] {
  const config = structuredClone(original.config);
  const arrays: null[][] = Array.from({ length: 16 }, () => []);
  (config.requests as { body?: unknown }[])[0]!.body = { kind: 'json', value: arrays };
  let remaining = 65_536 - nodes({ ...original, config });
  for (const array of arrays) {
    const count = Math.min(4096, remaining);
    array.push(...Array<null>(count).fill(null));
    remaining -= count;
  }
  return config;
}
async function original(metadata: Metadata): Promise<EventBinding> {
  await seed(metadata);
  const revision = await append(metadata, await createSuite(metadata));
  const body = runRequest(revision.id);
  body.budget.outputBytes = 100000;
  await metadata.runs.execute(runCommand(revision.id, 70, body));
  const key = (await metadata.dispatch.scan({ lane: 'queued', limit: 1 })).items[0]!.key;
  await metadata.dispatch.claim(key);
  const binding = { key, journalAuthority: authority };
  await metadata.dispatch.observe({ ...binding, snapshot: snapshotFor(key, { lastSeq: 900 }) });
  return binding;
}

requirePostgresInCi();
describe.each(DIALECTS)('dispatch claims and event custody conform on %s', (dialect) => {
  const fixture = dialectFixture(dialect);

  it('scans, reads, claims, observes and releases, and replays every step after reopen', async () => {
    const path = fixture.path();
    let metadata = await fixture.open(path, options());
    await seed(metadata);
    const revision = await append(metadata, await createSuite(metadata));
    const run = await metadata.runs.execute(runCommand(revision.id));
    const queued = await metadata.dispatch.scan({ lane: 'queued', limit: 1 });
    expect(queued.items[0]).toMatchObject({ order: 1, eligibility: { kind: 'ready' }, key: { runId: run.id } });
    const key = queued.items[0]!.key;
    const offer = await metadata.dispatch.readOffer(key);
    expect(offer.offer.config).toEqual(revision.config);
    const claims = await Promise.all([metadata.dispatch.claim(key), metadata.dispatch.claim(key)]);
    expect(claims.map((value) => value.kind)).toEqual(['claimed', 'replay']);
    expect((await metadata.runs.getRun({ scope, id: run.id })).state).toBe('dispatching');
    const observed = await metadata.dispatch.observe({ journalAuthority: authority, key, snapshot: snapshotFor(key) });
    expect(observed).toMatchObject({ executionCharged: true, runChanged: true, run: { state: 'active', version: 3 } });
    expect(await metadata.dispatch.claim(key)).toEqual({ journalAuthority: authority, kind: 'acknowledged' });
    expect((await metadata.dispatch.scan({ lane: 'reconcile', limit: 1 })).items[0]?.key).toEqual(key);
    const final = snapshotFor(key, { state: 'exited', lastSeq: 2, admission: { state: 'released', disposition: 'settled' } });
    const released = await metadata.dispatch.observe({ journalAuthority: authority, key, snapshot: final });
    expect(released).toMatchObject({ executionCharged: false, run: { state: 'finalizing', outcome: 'pending' } });
    await fixture.close(metadata);
    metadata = await fixture.open(path, { ...options(), runtime: null, runs: { profiles: [], pendingLimit: 256 } });
    expect(await metadata.dispatch.claim(key)).toEqual({ journalAuthority: authority, kind: 'acknowledged' });
    expect(await metadata.dispatch.readOffer(key)).toEqual(offer);
    expect(await metadata.dispatch.observe({ journalAuthority: authority, key, snapshot: final })).toEqual({ ...released, runChanged: false });
    expect((await metadata.dispatch.scan({ lane: 'reconcile', limit: 1 })).items).toEqual([]);
  });

  it('keeps a maximum-node original intact', async () => {
    const metadata = await fixture.open(undefined, options());
    await seed(metadata);
    const suite = await createSuite(metadata);
    await metadata.runs.execute(runCommand((await append(metadata, suite)).id));
    const key = (await metadata.dispatch.scan({ lane: 'queued', limit: 1 })).items[0]!.key;
    const body = request(2);
    body.config = nodeConfig((await metadata.dispatch.readOffer(key)).offer);
    const revision = await append(metadata, suite, 61, body);
    const run = await metadata.runs.execute(runCommand(revision.id, 71));
    const page = await metadata.dispatch.scan({ lane: 'queued', limit: 32 });
    const result = await metadata.dispatch.readOffer(page.items.find((item) => item.key.runId === run.id)!.key);
    expect(nodes(result.offer)).toBe(65_536);
    expect(result.offer.config).toEqual(revision.config);
    expect(Buffer.byteLength(encodeJson(result.offer, 2_097_152))).toBeLessThan(2_097_152);
  });

  it('carries the five event methods and keeps durable custody across reopen', async () => {
    const path = fixture.path();
    let metadata = await fixture.open(path, options(100000));
    const binding = await original(metadata);
    expect(await metadata.events.load(binding)).toMatchObject({ durableThrough: 0, eventCount: 0, retainedBytes: 0 });
    expect(await metadata.events.ingest(eventRequest(binding, 0, 100))).toMatchObject({ inserted: 100, ackThrough: 100 });
    await expect(metadata.events.ingest(eventRequest(binding, 0, 101))).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await metadata.events.scan({ limit: 1 })).toMatchObject({ items: [{ kind: 'ready', binding }] });
    await expect(metadata.events.confirmAck({ binding, throughSeq: 100, receipt: ack(binding, 101) })).rejects.toMatchObject({ code: 'invalid_input' });
    expect((await metadata.events.recordProblem({ binding, after: 100, kind: 'missing_receipt' })).blockedReason).toBe('missing_receipt');
    expect(await metadata.events.confirmAck({ binding, throughSeq: 100, receipt: ack(binding, 100) })).toMatchObject({
      ackConfirmedThrough: 100,
      durableThrough: 100,
    });
    await fixture.close(metadata);
    metadata = await fixture.open(path, { ...options(100000), runtime: null });
    const state = await metadata.events.load(binding);
    expect(state).toMatchObject({ ackConfirmedThrough: 100, durableThrough: 100, eventCount: 100 });
    expect(await metadata.events.ingest(eventRequest(binding, 0, 100))).toEqual({ state, inserted: 0, ackThrough: 100 });
  });

  it('refuses the maximum original batch beyond quota without retaining any of it', async () => {
    const metadata = await fixture.open(undefined, options(100000));
    const binding = await original(metadata);
    const batch = large(binding);
    grow(batch, 262144);
    expect(await metadata.events.ingest({ binding, after: 0, batch })).toMatchObject({
      inserted: 0,
      state: { blockedReason: 'quota_exhausted', durableThrough: 0 },
    });
  });
});
