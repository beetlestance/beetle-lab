import { describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { encodeCanonicalJson, validate } from '@beetle/contracts';
import { openOutputRuntime } from '../../src/bootstrap/output-runtime/index.js';
import { createRunnerGateway } from '../../src/adapters/outbound/runner/index.js';
import { StorageError } from '../../src/adapters/outbound/sqlite/protocol.js';
import { EVENT_ROW_ALLOWANCE } from '../../src/ports/events.js';
import type { OutputFinalizations } from '../../src/ports/output-finalization.js';
import { ack, request } from '../storage/events/fixtures.js';
import { binary, descriptor, peer, seeded, sha } from '../output-transfer/peer-fixture.js';
import { selected } from '../retention/apply-fixture.js';
import { scope } from '../retention/fixture.js';
import { settingsFixture } from '../storage/fixture.js';
import { DIALECTS, dialectFixture, requirePostgresInCi } from './dialects.js';

// Plan P7: the output settlement executor and a retention Apply run whole on each dialect. Their
// stores are seeded natively as SQLite files (storage/output-settlement and retention fixtures);
// on Postgres the real metadata move carries each into its own database first.
function observeFinalizations(store: OutputFinalizations) {
  const pending = { execution: false, events: false };
  const finalizations: OutputFinalizations = {
    finalize: async (input) => {
      const value = await store.finalize(input);
      if (value.kind === 'pending' && value.reason in pending) pending[value.reason as keyof typeof pending] = true;
      return value;
    },
  };
  return { pending, finalizations };
}
async function whenFree(work: () => Promise<unknown>): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await work();
      return;
    } catch (error) {
      if (!(error instanceof StorageError && error.code === 'queue_full') || Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}
function releasedSnapshot(f: ReturnType<typeof seeded>) {
  const header = f.db.prepare('SELECT snapshot_json FROM execution_records WHERE attempt_id=?').get(f.binding.key.attempt.attemptId);
  if (typeof header?.snapshot_json !== 'string') throw new Error('Missing synthetic retained header');
  const released = validate('AttemptSnapshot', {
    ...JSON.parse(header.snapshot_json),
    state: 'exited',
    lastSeq: 2,
    admission: { state: 'released', disposition: 'settled' },
    systemStopReason: null,
    exitEvidence: { exitCode: 0, oomKilled: false, observedAt: '2026-01-01T00:01:00Z' },
  });
  if (!released.ok) throw new Error('Invalid synthetic release');
  return released.value;
}

requirePostgresInCi();
describe.each(DIALECTS)('settlement and retention executors run on %s', (dialect) => {
  const storage = dialectFixture(dialect);

  it('publishes, settles and finalizes a run through the output runtime, then replays after reopen', async () => {
    const bytes = binary();
    const empty = Buffer.alloc(0);
    const f = seeded([descriptor(bytes), descriptor(empty, 1)]);
    const path = storage.path();
    const envelope = { ...f.envelope, closure: { ...f.envelope.closure, finalAgentSeq: 2 } };
    const released = releasedSnapshot(f);
    f.db.prepare('VACUUM INTO ?').run(path);
    f.db.close();
    await storage.adopt(path, settingsFixture().chain.installation.id);
    let metadata = await storage.open(path, { runs: f.config });
    const root = await realpath(await mkdtemp(join(tmpdir(), 'beetle-output-settlement-')));
    await chmod(root, 0o700);
    const remote = await peer(envelope, [bytes, empty]);
    const gateway = createRunnerGateway(remote.loaded);
    const failures: unknown[] = [];
    const a = f.binding.key.attempt;
    const key = { id: f.binding.key.runId, scope: { kind: 'workspace' as const, organizationId: a.organizationId, workspaceId: a.workspaceId } };
    const before = await metadata.runs.getRun(key);
    const charged = (await metadata.inputs.storage()).chargedBytes;
    const observed = observeFinalizations(metadata.finalizations);
    const runtime = await openOutputRuntime({
      dataRoot: root, outputs: metadata.outputs, absences: metadata.absences, observations: metadata.dispatch,
      runs: metadata.runs, gateway, finalizations: observed.finalizations, freeSpaceReserveBytes: 0, intervalMs: 25,
      onFailure: async (error) => { failures.push(error); },
    });
    try {
      await vi.waitFor(async () => {
        const value = await metadata.outputs.load(f.binding);
        expect(value.kind === 'adopted' && value.artifacts.every((artifact) => artifact.phase === 'published')).toBe(true);
      }, { timeout: 10000, interval: 25 });
      const state = await metadata.outputs.load(f.binding);
      if (state.kind !== 'adopted') throw new Error('Missing published source');
      for (const [ordinal, expected] of [bytes, empty].entries()) {
        const actual = await readFile(join(root, 'outputs/published', a.organizationId, a.workspaceId, key.id, a.attemptId, state.artifacts[ordinal]!.token));
        expect(sha(actual)).toBe(sha(expected));
      }
      const batch = request(f.binding, 0, 2);
      await whenFree(() => metadata.events.ingest(batch));
      await metadata.dispatch.observe({ key: f.binding.key, journalAuthority: f.binding.journalAuthority, snapshot: released });
      await vi.waitFor(() => expect(observed.pending.events).toBe(true), { timeout: 10000, interval: 25 });
      await metadata.events.confirmAck({ binding: f.binding, throughSeq: 2, receipt: ack(f.binding, 2) });
      await vi.waitFor(async () => expect(await metadata.runs.getRun(key)).toMatchObject({ state: 'finished', outcome: 'passed', validationStatus: 'passed' }), { timeout: 10000, interval: 25 });
      const command = { binding: f.binding, sourceDigest: envelope.sourceDigest, manifestDigest: envelope.manifest.manifestDigest, expectedRunVersion: before.version };
      const receipt = await metadata.finalizations.finalize(command);
      const retained = batch.batch.events.reduce((sum, event) => sum + Buffer.byteLength(encodeCanonicalJson(event, 4096)) + EVENT_ROW_ALLOWANCE, 0)
        + Buffer.byteLength(encodeCanonicalJson(envelope.manifest, 73728)) + bytes.length;
      expect(receipt).toMatchObject({ kind: 'finalized', receipt: { retainedPayloadBytes: retained, refundedBytes: before.budget.outputBytes - retained } });
      expect((await metadata.inputs.storage()).chargedBytes).toBe(charged - before.budget.outputBytes + retained);
      expect((await metadata.results.getRunResult(key)).result).toEqual(envelope.manifest.result);
      expect(remote.unexpected).toEqual([]);
      expect(failures).toEqual([]);
      await runtime.close();
      await storage.close(metadata);
      metadata = await storage.open(path, { runs: f.config });
      expect(await metadata.finalizations.finalize(command)).toEqual(receipt);
    } finally {
      await runtime.close();
      await gateway.close();
      await remote.close();
      await storage.close(metadata);
      await rm(root, { recursive: true, force: true });
    }
  }, 60000);

  it('admits a retention Apply, settles every candidate, completes and discards with exact charges', async () => {
    const f = selected();
    const path = storage.path();
    f.db.prepare('VACUUM INTO ?').run(path);
    const originalUsage = f.db.prepare('SELECT charged_bytes FROM installation_storage_usage').get()?.charged_bytes;
    const installation = f.settings.chain(scope).installation;
    f.db.close();
    await storage.adopt(path, installation.id);
    const metadata = await storage.open(path, { runtime: null, runs: f.config, installation });
    const receipt = await metadata.retention.apply(f.input);
    expect(receipt).toMatchObject({ state: 'admitted', maximumCandidates: 3, snapshotId: f.page.id });
    expect(await metadata.retention.apply(f.input)).toEqual(receipt);
    expect((await metadata.inputs.storage()).chargedBytes).toBe(originalUsage);
    const key = { scope, id: f.page.id };
    for (const member of f.page.candidates)
      await metadata.outputSettlements.settle({ key: { scope, id: member.deletionId, runId: member.id }, agentReply: null });
    const completed = await metadata.retention.get(key, Date.parse('2026-11-14T12:03:00.000Z'));
    expect(completed).toMatchObject({ state: 'completed', completedCount: 3 });
    await storage.close(metadata);
    const fresh = await storage.open(path, { runtime: null, runs: f.config, installation });
    expect((await fresh.retention.get(key, Date.parse('2026-11-14T12:04:00.000Z'))).completedAt).toBe(completed.completedAt);
    expect((await fresh.retention.discard(key, Date.parse('2026-11-14T12:04:00.000Z'))).refundedLogicalBytes).toBe(131072);
    expect((await fresh.inputs.storage()).chargedBytes).toBe(3 * 2560 + 512);
    await storage.close(fresh);
  }, 60000);
});
