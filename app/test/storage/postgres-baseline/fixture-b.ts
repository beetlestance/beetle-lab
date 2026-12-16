/**
 * Synthetic rows for the domain (b) trigger parity cases, committed after the domain (a) base
 * rows: one acknowledged run with an event, one queued run with an offered attempt, and one
 * queued standalone export. Written as SQL both engines accept; a `sqliteOnly` row runs on SQLite
 * alone (a SQLite pragma, for example).
 */
import { CREATED, SHA, id, ids } from './fixture.js';

/** A statement both engines run, or one only SQLite or only Postgres runs (a pragma, a trigger toggle). */
export type FixtureRow = string | { readonly sqliteOnly: string } | { readonly postgresOnly: string };

export const idsB = {
  run1: id(0x100), att1: id(0x101), run2: id(0x102), att2: id(0x103), run3: id(0x104), att3: id(0x105),
  exp1: id(0x110), expAtt1: id(0x111), exp2: id(0x112), expAtt2: id(0x113),
  journal: id(0x120), journal2: id(0x121), request: id(0x122), fresh: id(0x130), fresh2: id(0x131),
};
export const DIGEST = 'b'.repeat(64);
export const EXPORT_DIGEST = 'd'.repeat(64);
export const ASSIGNMENT = 'e'.repeat(64);
export const REGISTRY = 'c'.repeat(64);
export const LATER = '2026-12-17T00:00:01.000Z';
const { org, ws, suite, revision } = ids;
const q = (text: string) => `'${text.replaceAll("'", "''")}'`;

export function runSnapshot(runId: string, requestedAt = CREATED): string {
  return JSON.stringify({
    id: runId, scope: { organizationId: org, workspaceId: ws }, suiteId: suite, revisionId: revision,
    requestedAt, engine: { profileId: 'k6' },
  });
}

export function runInsert(runId: string, attemptId: string, requestedAt = CREATED, extra = { columns: '', values: '' }): string {
  return `INSERT INTO runs(id,organization_id,workspace_id,suite_id,revision_id,active_attempt_id,version,state,outcome,validation_status,cancellation_requested,requested_at,snapshot_json${extra.columns}) VALUES('${runId}','${org}','${ws}','${suite}','${revision}','${attemptId}',1,'queued','pending','pending',0,'${requestedAt}',${q(runSnapshot(runId, requestedAt))}${extra.values})`;
}

const BUDGET = { cpuMillis: 1000, memoryBytes: 1048576, pids: 64, timeoutMs: 60000, outputBytes: 1048576 };
export function offer(attemptId: string, config: unknown = {}): string {
  return JSON.stringify({
    attemptId, organizationId: org, workspaceId: ws, intentDigest: DIGEST, config, budget: BUDGET,
    executionPolicy: { mode: 'parallel', preferIdle: false }, inputs: [], secretReferences: [],
  });
}

export function attemptInsert(attemptId: string, runId: string, ordinal = 1, offerJson = offer(attemptId)): string {
  return `INSERT INTO attempts(id,run_id,organization_id,workspace_id,ordinal,intent_digest,offer_json,registry_json,state,foundation_owned) VALUES('${attemptId}','${runId}','${org}','${ws}',${ordinal},'${DIGEST}',${q(offerJson)},'{}','offered',1)`;
}

export const orderInsert = (attemptId: string, purpose = 'performance') =>
  `INSERT INTO execution_orders(purpose,attempt_id) VALUES('${purpose}','${attemptId}')`;
export const queueOrder = (attemptId: string) => `(SELECT queue_order FROM execution_orders WHERE attempt_id='${attemptId}')`;

export function intentInsert(attemptId: string, runId: string, overrides: Partial<Record<string, string>> = {}): string {
  const bytes = Buffer.byteLength(offer(attemptId));
  const values: Record<string, string> = {
    queue_order: queueOrder(attemptId), attempt_id: `'${attemptId}'`, run_id: `'${runId}'`, organization_id: `'${org}'`,
    workspace_id: `'${ws}'`, intent_digest: `'${DIGEST}'`, profile_alias: "'k6'", registry_digest: `'${REGISTRY}'`,
    cpu_millis: '1000', memory_bytes: '1048576', pids: '64', timeout_ms: '60000', output_bytes: '1048576',
    mode: "'parallel'", prefer_idle: '0', staging_policy: '1', offer_bytes: String(bytes), input_bytes: '0',
    secret_bytes: '0', manifest_bytes: '65536', metadata_bytes: '65536', staging_bytes: String(bytes + 131072),
    ...overrides,
  };
  return `INSERT INTO execution_intents(${Object.keys(values).join(',')}) VALUES(${Object.values(values).join(',')})`;
}

export const outboxInsert = (attemptId: string) =>
  `INSERT INTO dispatch_outbox(attempt_id,intent_digest) VALUES('${attemptId}','${DIGEST}')`;
export const recordInsert = (attemptId: string, runId: string, journal: string | null = idsB.journal) =>
  `INSERT INTO execution_records(attempt_id,queue_order,run_id,organization_id,workspace_id,intent_digest,delivery_attempt_id,output_attempt_id,journal_authority) VALUES('${attemptId}',${queueOrder(attemptId)},'${runId}','${org}','${ws}','${DIGEST}','${attemptId}','${attemptId}',${journal === null ? 'NULL' : `'${journal}'`})`;
export const allocationInsert = (attemptId: string, runId: string, maximum = 1048576) =>
  `INSERT INTO attempt_output_allocations(attempt_id,run_id,organization_id,workspace_id,maximum_payload_bytes,metadata_bytes,charged_bytes,version) VALUES('${attemptId}','${runId}','${org}','${ws}',${maximum},65536,${maximum + 65536},1)`;
export const cleanupControl = (attemptId: string, runId: string) =>
  `INSERT INTO backend_cleanup_controls(attempt_id,run_id,organization_id,workspace_id,policy_version,reserved_bytes,allocation_bytes,reserve_bytes) VALUES('${attemptId}','${runId}','${org}','${ws}',1,65536,1000000000,0)`;

export function snapshot(attemptId: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    protocolVersion: '1.0', organizationId: org, workspaceId: ws, attemptId, generation: 1, intentDigest: DIGEST,
    state: 'running', lastSeq: 0, retainedStartSeq: 0, cancelRequested: false, ...extra,
  });
}

export function eventJson(attemptId: string, seq: number, kind = 'runtime.started'): string {
  return JSON.stringify({ seq, generation: 1, attemptId, organizationId: org, workspaceId: ws, kind });
}

/** An event row whose byte counts follow the CHECK constraints, after `previous` retained bytes. */
export function eventInsert(attemptId: string, seq: number, previous: number, json = eventJson(attemptId, seq)): string {
  const charged = Buffer.byteLength(json) + 128;
  return `INSERT INTO run_events(attempt_id,generation,seq,canonical_json,charged_bytes,cumulative_bytes) VALUES('${attemptId}',1,${seq},${q(json)},${charged},${previous + charged})`;
}
export const firstEventBytes = Buffer.byteLength(eventJson(idsB.att1, 1)) + 128;

/** Dispatch, delivery and acknowledgment of `attemptId`, ending with an empty event cursor. */
export function acknowledged(runId: string, attemptId: string, journal: string): FixtureRow[] {
  return [
    orderInsert(attemptId),
    intentInsert(attemptId, runId),
    outboxInsert(attemptId),
    recordInsert(attemptId, runId, journal),
    allocationInsert(attemptId, runId),
    cleanupControl(attemptId, runId),
    `UPDATE dispatch_outbox SET possible_delivery=1,first_delivery_at='${CREATED}' WHERE attempt_id='${attemptId}'`,
    `UPDATE execution_records SET acknowledged_generation=1,snapshot_json=${q(snapshot(attemptId))},delivery_attempt_id=NULL WHERE attempt_id='${attemptId}'`,
    `UPDATE attempts SET generation=1,state='running' WHERE id='${attemptId}'`,
    `INSERT INTO event_cursors(attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation) VALUES('${attemptId}','${runId}','${org}','${ws}','${DIGEST}','${journal}',1)`,
  ];
}

const ENGINE = { id: 'k6', imageDigest: 'img', configVersion: 1 };
export function exportIntent(exportId: string, attemptId: string): string {
  return JSON.stringify({
    id: exportId, activeAttemptId: attemptId, scope: { organizationId: org, workspaceId: ws }, revisionId: revision,
    suiteId: suite, sourceProfileId: 'k6', budget: BUDGET, executionPolicy: { mode: 'parallel', preferIdle: false },
    options: { maximumBuildBytes: 65536, scriptTimeoutMs: 1000 }, revisionDigest: 'digest', engine: ENGINE,
  });
}

export function exportInsert(exportId: string, attemptId: string, inputCount = 1): string {
  return `INSERT INTO export_jobs(id,organization_id,workspace_id,suite_id,revision_id,attempt_id,queue_order,original_id,intent_digest,input_count,source_profile,registry_digest,assignment_digest,intent_json,cpu_millis,memory_bytes,pids,timeout_ms,output_bytes,staging_bytes,mode,maximum_build_bytes,version,state,output_charged) VALUES('${exportId}','${org}','${ws}','${suite}','${revision}','${attemptId}',${queueOrder(attemptId)},'${exportId}','${EXPORT_DIGEST}',${inputCount},'k6','${REGISTRY}','${ASSIGNMENT}',${q(exportIntent(exportId, attemptId))},1000,1048576,64,60000,1048576,1,'parallel',65536,1,'queued',0)`;
}

export function assignment(exportId: string, attemptId: string, inputs: unknown[] = [{ id: ids.input1, sha256: SHA, bytes: 12 }]): string {
  return JSON.stringify({
    purpose: 'standalone_export', assignmentDigest: ASSIGNMENT, exportId,
    source: { revisionId: revision, revisionDigest: 'digest' },
    offer: {
      attemptId, organizationId: org, workspaceId: ws, intentDigest: EXPORT_DIGEST, budget: BUDGET,
      executionPolicy: { mode: 'parallel', preferIdle: false }, inputs, engine: ENGINE, installedIdentity: 'inst',
      requiredCapabilities: [],
    },
    options: { maximumBuildBytes: 65536, scriptTimeoutMs: 1000 },
  });
}
export const PROFILE = JSON.stringify({ engine: ENGINE, installedIdentity: 'inst', requiredCapabilities: [] });
export const originalInsert = (exportId: string, attemptId: string, assignmentJson = assignment(exportId, attemptId)) =>
  `INSERT INTO export_originals(export_id,assignment_digest,assignment_json,profile_json) VALUES('${exportId}','${ASSIGNMENT}',${q(assignmentJson)},${q(PROFILE)})`;
export const pinInsert = (exportId: string, sha = SHA) =>
  `INSERT INTO export_input_pins(export_id,organization_id,workspace_id,input_id,sha256,bytes) VALUES('${exportId}','${org}','${ws}','${ids.input1}','${sha}',12)`;
export const claimExport = (exportId: string) =>
  `UPDATE export_jobs SET possible_delivery=1,execution_charged=1,output_charged=65536,journal_authority='${idsB.journal2}',state='dispatching',version=2 WHERE id='${exportId}'`;

const { run1, att1, run2, att2, exp1, expAtt1 } = idsB;

/** The committed domain (b) base, on top of the domain (a) base rows. */
export const baseRowsB: readonly FixtureRow[] = [
  runInsert(run1, att1),
  attemptInsert(att1, run1),
  ...acknowledged(run1, att1, idsB.journal),
  `UPDATE runs SET state='active',version=2 WHERE id='${run1}'`,
  eventInsert(att1, 1, 0),
  runInsert(run2, att2, LATER),
  attemptInsert(att2, run2),
  orderInsert(att2),
  orderInsert(expAtt1, 'standalone_export'),
  exportInsert(exp1, expAtt1),
  originalInsert(exp1, expAtt1),
];
