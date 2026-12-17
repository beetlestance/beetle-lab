/**
 * Domain (c) custody rows for the cross-domain trigger cases (`trigger-cases-custody.ts`), keyed
 * on P4b's acknowledged attempt (`idsB.att1`). The triggers under test do not admit these rows
 * from a bare guard, so `plant` writes them past the insert triggers: SQLite drops the named
 * insert triggers and defers its foreign keys, Postgres switches to the replica role, which skips
 * triggers and foreign keys. Every case rolls back, so nothing dropped or skipped survives it.
 */
import type { FixtureRow } from './fixture-b.js';
import { DIGEST, idsB } from './fixture-b.js';
import { CREATED, ids } from './fixture.js';
import { idsC } from './fixture-c.js';

const { org, ws } = ids;
const { att1, run1, journal } = idsB;
export const HEX_A = 'a'.repeat(64);
export const HEX_C = 'c'.repeat(64);
const head = `'${att1}','${run1}','${org}','${ws}','${DIGEST}','${journal}',1`;
const custody = 'attempt_id,run_id,organization_id,workspace_id,intent_digest,journal_authority,generation';
const closing = 'final_agent_seq,retained_payload_bytes,refunded_bytes,run_version,state,outcome,validation_status';
export const slotJson = `{"v":1,"t":"${idsC.token1}","o":0,"p":"published","i":"x","w":null}`;

/** One planted row: the statement and the SQLite insert triggers that would refuse it. */
interface Planted {
  readonly sql: string;
  readonly drops: readonly string[];
}

const intentColumns =
  'id,run_id,attempt_id,organization_id,workspace_id,request_id,run_version,deletion_version,version,kind,requested_at,closure_digest,retained_payload_bytes,metadata_bytes,file_count,pending_files';

export const rows = {
  source: {
    sql: `INSERT INTO execution_output_sources(${custody},version,source_digest,manifest_digest,final_agent_seq,closure_json) VALUES(${head},1,'${HEX_A}','${HEX_C}',1,'{}')`,
    drops: ['output_source_insert'],
  },
  payload: {
    sql: `INSERT INTO execution_output_payloads(attempt_id,kind,canonical_json) VALUES('${att1}','manifest','{}')`,
    drops: ['output_payload_insert'],
  },
  slot: {
    sql: `INSERT INTO execution_output_slots(attempt_id,ordinal,slot_json) VALUES('${att1}',0,'${slotJson}')`,
    drops: ['output_slot_insert'],
  },
  finalization: {
    sql: `INSERT INTO execution_output_finalizations(${custody},source_digest,manifest_digest,${closing}) VALUES(${head},'${HEX_A}','${HEX_C}',1,0,0,3,'finished','passed','passed')`,
    drops: ['finalization_insert', 'finalization_apply'],
  },
  absence: {
    sql: `INSERT INTO execution_output_absences(${custody},proof_digest,final_agent_seq,proof_json) VALUES(${head},'${HEX_A}',1,'{}')`,
    drops: ['absence_proof_insert'],
  },
  receipt: {
    sql: `INSERT INTO execution_output_absence_finalizations(${custody},proof_digest,${closing},reason) VALUES(${head},'${HEX_A}',1,0,0,3,'cancelled','inconclusive','pending','cancelled')`,
    drops: ['absence_receipt_insert', 'absence_receipt_apply'],
  },
  stopped: {
    sql: `INSERT INTO execution_stopped_history(attempt_id,proof_digest,canonical_json,digest,bytes) VALUES('${att1}','${HEX_A}','{}','${HEX_A}',2)`,
    drops: ['stopped_history_insert'],
  },
  sourceStopped: {
    sql: `INSERT INTO execution_source_stopped_history(attempt_id,source_digest,canonical_json,digest,bytes) VALUES('${att1}','${HEX_A}','{}','${HEX_A}',2)`,
    drops: ['source_stopped_history_insert'],
  },
  pin: {
    sql: `INSERT INTO run_pins(run_id,organization_id,workspace_id,pinned_at,request_id) VALUES('${run1}','${org}','${ws}','${CREATED}','${idsC.request1}')`,
    drops: ['run_pin_insert', 'run_pin_epoch_insert'],
  },
  /** A source deletion of the attempt's one slot, before any file progress. */
  intent: {
    sql: `INSERT INTO output_deletion_intents(${intentColumns}) VALUES('${idsC.deletion1}','${run1}','${att1}','${org}','${ws}','${idsC.request1}',2,1,1,'source','${CREATED}','${HEX_A}',0,65536,1,1)`,
    drops: ['output_deletion_begin', 'cleanup_control_deletion', 'retention_deletion_insert'],
  },
  file: {
    sql: `INSERT INTO output_deletion_files(deletion_id,attempt_id,ordinal,original_version,version,absent) VALUES('${idsC.deletion1}','${att1}',0,1,1,0)`,
    drops: ['output_deletion_file_insert', 'cleanup_control_file_insert'],
  },
  ack: {
    sql: `INSERT INTO backend_output_cleanup_acks(deletion_id,version,body_json,reply_digest,logical_bytes) VALUES('${idsC.deletion1}',1,'{}','${HEX_A}',514)`,
    drops: ['cleanup_ack_insert'],
  },
  retired: {
    sql: `INSERT INTO backend_retired_runs(run_id,attempt_id,deletion_id,organization_id,workspace_id,tombstone_json,tombstone_digest,charged_bytes) VALUES('${idsC.run1}','${idsC.att1}','${idsC.deletion1}','${org}','${ws}','{}','${HEX_A}',2560)`,
    drops: ['backend_retired_insert'],
  },
  epoch: {
    sql: `INSERT INTO retention_workspace_epochs(workspace_id,organization_id,epoch,charged_bytes) VALUES('${ws}','${org}',1,512)`,
    drops: ['retention_epoch_insert'],
  },
  snapshot: {
    sql: `INSERT INTO retention_snapshots(id,organization_id,workspace_id,request_id,intent_digest,captured_at,expires_at,epoch,body_json,state,charged_bytes) VALUES('${idsC.snapshot1}','${org}','${ws}','${idsC.request1}','${HEX_A}','${CREATED}','2026-12-18T00:00:00.000Z',1,'${JSON.stringify({ id: idsC.snapshot1, requestId: idsC.request1, intentDigest: HEX_A, scope: { organizationId: org, workspaceId: ws } })}','preview',131072)`,
    drops: ['retention_snapshot_insert'],
  },
  progress: {
    sql: `INSERT INTO retention_progress(snapshot_id,ordinal,run_id,deletion_id,request_id,body_json) VALUES('${idsC.snapshot1}',0,'${run1}','${idsC.deletion1}','${idsC.request1}','{}')`,
    drops: ['retention_progress_insert'],
  },
  closure: {
    sql: `INSERT INTO event_closures(attempt_id,generation,reason,durable_through,closed_through) VALUES('${att1}',1,'quota_exhausted',1,1)`,
    drops: ['event_closure_insert'],
  },
  /** A pending copy release (decision 057) of P4b's acknowledged attempt. */
  copyRelease: {
    sql: `INSERT INTO output_copy_releases(attempt_id,run_id,organization_id,workspace_id,release_id,state) VALUES('${att1}','${run1}','${org}','${ws}','${idsC.release1}','pending')`,
    drops: ['output_copy_release_insert'],
  },
  /** An undelivered outbox row for P4b's second (offered) attempt, which has no cleanup control. */
  outbox: {
    sql: `INSERT INTO dispatch_outbox(attempt_id,intent_digest) VALUES('${idsB.att2}','${DIGEST}')`,
    drops: ['outbox_initial_attempt', 'outbox_no_replace', 'outbox_requires_summary', 'outbox_owned_summary'],
  },
} satisfies Record<string, Planted>;

export type PlantedRow = keyof typeof rows;

/** Writes `names` in order past their insert triggers (see the file comment). */
export function plant(...names: PlantedRow[]): FixtureRow[] {
  const planted = names.map((name) => rows[name]);
  const drops = new Set(planted.flatMap((row) => row.drops));
  return [
    { sqliteOnly: 'PRAGMA defer_foreign_keys=ON' },
    ...[...drops].map((trigger) => ({ sqliteOnly: `DROP TRIGGER ${trigger}` })),
    { postgresOnly: 'SET LOCAL session_replication_role=replica' },
    ...planted.map((row) => row.sql),
    { postgresOnly: 'SET LOCAL session_replication_role=origin' },
  ];
}

/** Turns off other refusing triggers on `table` for one case, so the probe reaches the one under test. */
export function without(table: string, triggers: readonly string[]): FixtureRow[] {
  return triggers.flatMap((trigger) => [
    { sqliteOnly: `DROP TRIGGER ${trigger}` },
    { postgresOnly: `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}` },
  ]);
}
