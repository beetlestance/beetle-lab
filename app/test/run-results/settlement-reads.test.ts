import { expect, it, vi } from 'vitest';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openOutputRuntime } from '../../src/bootstrap/output-runtime/index.js';
import { createRunnerGateway } from '../../src/adapters/outbound/runner/index.js';
import type { Metadata } from '../../src/adapters/outbound/sqlite/index.js';
import { storageFixture } from '../storage/fixture.js';
import { binary, descriptor, peer, seeded } from '../output-transfer/peer-fixture.js';
import { request as eventRequest } from '../storage/events/fixtures.js';

const storage = storageFixture();
const background = new Set(['eventIngest', 'outputAdopt', 'outputReadSource', 'dispatchReadOffer']);
const interactive = new Set(['getRunResult', 'getRunEvents', 'listRunArtifacts']);
interface Span { kind: string; start: number; end?: number; refused?: boolean; holders?: string[] }
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Records every large original's slot interval and, for each refusal, the large kinds then in flight. */
function instrument(metadata: Metadata): Span[] {
  const spans: Span[] = [];
  const target = metadata as unknown as { call(operation: { kind: string }): Promise<unknown> };
  const call = target.call.bind(metadata);
  target.call = (operation) => {
    if (!background.has(operation.kind) && !interactive.has(operation.kind)) return call(operation);
    const span: Span = { kind: operation.kind, start: performance.now() };
    const holders = spans.filter((value) => value.end === undefined && !value.refused).map((value) => value.kind);
    spans.push(span);
    return call(operation).then(
      (value) => { span.end = performance.now(); return value; },
      (error: { code?: string }) => {
        span.end = performance.now();
        if (error.code === 'queue_full') Object.assign(span, { refused: true, holders });
        throw error;
      });
  };
  return spans;
}

/** A finished attempt with one 128 KiB artifact still to publish and `total` events still to ingest. */
async function settling(total: number) {
  const bytes = binary(); const f = seeded([descriptor(bytes)]); const path = storage.path();
  f.db.prepare('VACUUM INTO ?').run(path); f.db.close();
  const envelope = { ...f.envelope, closure: { ...f.envelope.closure, finalAgentSeq: total } };
  const metadata = await storage.open(path, { runs: f.config });
  const spans = instrument(metadata);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-settle-'))); await chmod(root, 0o700);
  const remote = await peer(envelope, [bytes]); const gateway = createRunnerGateway(remote.loaded);
  const failures: unknown[] = [];
  const runtime = await openOutputRuntime({ dataRoot: root, outputs: metadata.outputs, absences: metadata.absences,
    observations: metadata.dispatch, runs: metadata.runs, gateway, finalizations: metadata.finalizations,
    freeSpaceReserveBytes: 0, onFailure: async (error) => { failures.push(error); } });
  const attempt = f.binding.key.attempt;
  const key = { id: f.binding.key.runId, scope: { kind: 'workspace' as const, organizationId: attempt.organizationId, workspaceId: attempt.workspaceId } };
  let stopped = false; let ingested = 0;
  // The delivery runtime's shape: one serial loop, 250 ms turns, two Offer reads then one event batch (<=100).
  const delivery = (async () => {
    for (let lane = 0; !stopped; lane = (lane + 1) % 3) {
      try {
        if (lane === 2 && ingested < total) {
          const count = Math.min(100, total - ingested);
          await metadata.events.ingest(eventRequest(f.binding, ingested, count)); ingested += count;
        } else await metadata.dispatch.readOffer(f.binding.key);
      } catch (error) {
        if ((error as { code?: string }).code !== 'queue_full') failures.push(error);
      }
      await pause(250);
    }
  })();
  let quiet: Promise<{ state: ReturnType<typeof runtime.state>; published: boolean }> | undefined;
  /** Stop both producers, keeping the metadata worker open. */
  function quiesce() {
    quiet ??= (async () => {
      stopped = true; await delivery; const state = runtime.state();
      await runtime.close().catch((error: unknown) => failures.push(error));
      await gateway.close(); await remote.close();
      return { state, published: remote.selectors.length > 0 };
    })();
    return quiet;
  }
  async function finish() {
    const { state, published } = await quiesce();
    if (storage.handles.has(metadata)) await storage.close(metadata);
    await rm(root, { recursive: true, force: true });
    return { state, published, ingested, failures };
  }
  const progress = () => ({ ingested, published: remote.selectors.length > 0 });
  return { metadata, key, binding: f.binding, spans, quiesce, finish, progress, stopped: () => stopped };
}

it('background settlement work holds at most one large slot, leaving one for reads', async () => {
  const s = await settling(100);
  try {
    const { metadata, key } = s;
    await pause(1000); // the output runtime adopts the source and publishes the artifact
    const binding = s.binding;
    expect((await metadata.outputs.load(binding)).kind).toBe('adopted');
    await s.quiesce(); // no other producer may race the same-tick calls below
    // Two background originals and one read issued in the same tick.
    const source = metadata.outputs.readSource(binding);
    const offer = metadata.dispatch.readOffer(binding.key);
    const result = metadata.results.getRunResult(key);
    await expect(offer).rejects.toMatchObject({ code: 'queue_full' });
    await expect(result).resolves.toMatchObject({ id: key.id });
    await source;
    // Genuine saturation by reads still refuses at once, for reads and producers alike.
    const first = metadata.results.getRunResult(key); const second = metadata.runEvents.getRunEvents({ ...key, limit: 100 });
    await expect(metadata.results.getRunResult(key)).rejects.toMatchObject({ code: 'queue_full' });
    await expect(metadata.outputs.readSource(binding)).rejects.toMatchObject({ code: 'queue_full' });
    await Promise.all([first, second]);
  } finally {
    expect((await s.finish()).failures).toEqual([]);
  }
}, 20000);

it('reads at the live-reader cadence are never refused by settlement work alone, and settlement completes', async () => {
  const s = await settling(400);
  const reads = [0, 1, 2].map(async (index) => {
    await pause(index * 650);
    for (let turn = 0; !s.stopped(); turn++) {
      const read = turn % 2 ? s.metadata.runEvents.getRunEvents({ ...s.key, limit: 100 }) : s.metadata.results.getRunResult(s.key);
      await read.catch(() => undefined); await pause(200);
    }
  });
  await pause(6000);
  const outcome = await s.finish(); await Promise.all(reads);
  const reads2 = s.spans.filter((span) => interactive.has(span.kind));
  const refused = reads2.filter((span) => span.refused);
  const bySettlement = refused.filter((span) => span.holders!.every((kind) => background.has(kind)));
  console.log(JSON.stringify({ reads: reads2.length, refused: refused.length, bySettlement: bySettlement.length,
    backgroundRefused: s.spans.filter((span) => span.refused && background.has(span.kind)).length }));
  expect(bySettlement).toEqual([]);
  expect(outcome).toMatchObject({ state: { status: 'running', problem: null }, published: true, ingested: 400, failures: [] });
}, 40000);

it('reads saturating both large slots never fail post-run producers; they finish once the reads stop', async () => {
  const s = await settling(400); let reading = true;
  const reads = [0, 1, 2].map(async () => {
    while (reading) {
      await Promise.allSettled([s.metadata.results.getRunResult(s.key), s.metadata.runEvents.getRunEvents({ ...s.key, limit: 100 })]);
      await new Promise((resolve) => setImmediate(resolve)); // a refusal settles at once: yield to timers
    }
  });
  await pause(3000); reading = false; await Promise.all(reads);
  const refusedDuringReads = s.spans.filter((span) => span.refused && background.has(span.kind)).length;
  await vi.waitFor(() => expect(s.progress()).toEqual({ ingested: 400, published: true }), { timeout: 15000, interval: 100 });
  const outcome = await s.finish();
  expect(refusedDuringReads).toBeGreaterThan(0);
  expect(outcome).toMatchObject({ state: { status: 'running', problem: null }, published: true, ingested: 400, failures: [] });
}, 40000);
