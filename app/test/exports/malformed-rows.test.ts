import { expect, it } from 'vitest';
import type { AttemptSnapshot } from '@beetle/contracts';
import { storageFixture, seed, scope } from '../storage/fixture.js';
import { createSuite, append, request } from '../storage/suites-fixture.js';
import { corruptRow } from '../storage/corrupt-row-fixture.js';
import { rawConnection } from '../storage/raw-connection-fixture.js';
import { options, createCommand } from './fixture.js';
import { sourceFixture } from './source-fixture.js';

const f = storageFixture();
const unavailable = { code: 'unavailable' };

async function claimed() {
  const path = f.path();
  const config = options();
  const metadata = await f.open(path, config);
  await seed(metadata);
  const body = request();
  body.config.secrets = [];
  const revision = await append(metadata, await createSuite(metadata), 60, body);
  const job = await metadata.exports.create(createCommand(revision.id));
  const key = { scope, id: job.id };
  const claim = await metadata.exportExecutions.claim(key);
  if (claim.kind === 'blocked' || claim.control.binding === null) throw Error('claim');
  return { path, config, metadata, key, claim, binding: claim.control.binding };
}

function corrupt(path: string, table: string, sql: string, value: string | number): void {
  const db = rawConnection(path);
  try {
    corruptRow(db, table, sql, value);
  } finally {
    db.close();
  }
}

it.each([
  ['a digest that does not name its proof', 'UPDATE export_absences SET proof_digest=?', 'f'.repeat(64)],
  ['a proof that its digest does not name', 'UPDATE export_absences SET proof_json=?', '{"version":1}'],
])('refuses a stored export absence with %s on replay', async (_name, sql, value) => {
  const e = await claimed();
  const admission = { state: 'rejected' as const, reason: 'controls_unavailable' as const };
  const snapshot: AttemptSnapshot = {
    protocolVersion: '1.0',
    ...e.binding.key.attempt,
    state: 'offered',
    phase: 'validate',
    lastSeq: 1,
    retainedStartSeq: 1,
    cancelRequested: false,
    admission,
  };
  const proof = {
    version: 1,
    ...e.binding.key.attempt,
    journalAuthority: e.binding.journalAuthority,
    finalAgentSeq: 1,
    admission,
    reason: 'unsupported_capability',
  };
  await e.metadata.exportExecutions.observe({ key: e.key, snapshot, journalAuthority: e.binding.journalAuthority });
  await e.metadata.exportOutputs.settleAbsence({ binding: e.binding, proof });
  await f.close(e.metadata);
  corrupt(e.path, 'export_absences', sql, value);
  const metadata = await f.open(e.path, { ...e.config, runtime: null });
  await expect(metadata.exportOutputs.settleAbsence({ binding: e.binding, proof })).rejects.toMatchObject(unavailable);
});

it.each([
  ['an offset past its bytes', 'UPDATE export_artifacts SET offset=bytes+?', 1],
  ['an unknown phase', 'UPDATE export_artifacts SET phase=?', 'archived'],
  ['a token that is not a UUID', 'UPDATE export_artifacts SET token=?', 'token'],
])('refuses a stored export artifact with %s on load', async (_name, sql, value) => {
  const e = await claimed();
  const original = await e.metadata.exportExecutions.original(e.key);
  const source = sourceFixture(original, e.claim.control, Buffer.from('synthetic standalone script\n'));
  await e.metadata.exportExecutions.observe({
    key: e.key,
    snapshot: source.snapshot,
    journalAuthority: e.binding.journalAuthority,
  });
  await e.metadata.exportOutputs.adopt({ binding: e.binding, envelope: source.envelope });
  await f.close(e.metadata);
  corrupt(e.path, 'export_artifacts', sql, value);
  const metadata = await f.open(e.path, { ...e.config, runtime: null });
  await expect(metadata.exportOutputs.load(e.binding)).rejects.toMatchObject(unavailable);
});
