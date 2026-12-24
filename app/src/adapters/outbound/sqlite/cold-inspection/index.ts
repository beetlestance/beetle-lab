import type { SqlConnection } from '../connection.js';
import { METADATA_SCHEMA_VERSION } from '../schema.js';
import { StorageError } from '../protocol.js';
import { revokedJournal } from '../agents/charge.js';
import { metadataSchemaNumber, readOnlyConnection } from './dialect.js';
/**
 * A run an agent up to 3.6.0 left `finalizing` by stopping its engine when it shut down (metadata 063): nothing
 * runs it and no user cancelled it, so it waits only for the new release to close it and never blocks the upgrade.
 */
const stoppedByAgent = `SELECT e.attempt_id,e.run_id FROM execution_records e JOIN runs x ON x.id=e.run_id
 WHERE x.state='finalizing' AND x.cancellation_requested=0 AND e.execution_charged=0 AND e.output_pending=1
 AND (EXISTS(SELECT 1 FROM execution_output_absences a WHERE a.attempt_id=e.attempt_id
   AND json_extract(a.proof_json,'$.reason')='cancelled')
  OR (json_extract(e.snapshot_json,'$.cancelRequested')=1
   AND EXISTS(SELECT 1 FROM execution_output_sources o WHERE o.attempt_id=e.attempt_id)))`;
/**
 * A run a release before schema 71 may hold `finalizing` for ever: its source is adopted and a file is not yet
 * published, which is where a damaged copy stopped it (decision 086). The new release resumes the transfer. The
 * release is the one an upgrade started from: an open operation may already have migrated the schema past it.
 */
const awaitingCopy = `SELECT e.attempt_id,e.run_id FROM execution_records e JOIN runs x ON x.id=e.run_id
 WHERE x.state='finalizing' AND e.execution_charged=0 AND e.output_pending=1
 AND EXISTS(SELECT 1 FROM execution_output_sources o WHERE o.attempt_id=e.attempt_id)
 AND EXISTS(SELECT 1 FROM execution_output_slots s WHERE s.attempt_id=e.attempt_id
   AND json_extract(s.slot_json,'$.p')!='published')`;
/** What a revoked agent still holds can never finish (decision 078); older schemas have no agents. */
function named(schema: number, from = schema): readonly (readonly [string, string])[] {
  const copying = from < DAMAGED_COPIES_SCHEMA_VERSION;
  const waiting = copying ? `${stoppedByAgent} UNION ${awaitingCopy}` : stoppedByAgent;
  // Only a run waiting for its files may keep an unpublished slot: a store move reads every slot of the others.
  const carried = copying ? ` AND s.attempt_id NOT IN (SELECT attempt_id FROM (${awaitingCopy}) copying)` : '';
  const stuckRuns = `SELECT run_id FROM (${waiting}) stuck`;
  const stuckAttempts = `SELECT attempt_id FROM (${waiting}) stuck`;
  const agents = schema >= AGENTS_SCHEMA_VERSION;
  const settled = (column: string) => (agents ? ` AND NOT ${revokedJournal(column)}` : '');
  const bound = (table: string, attempt: string) =>
    agents
      ? ` AND NOT EXISTS(SELECT 1 FROM execution_records r WHERE r.attempt_id=${table}.${attempt} AND ${revokedJournal('r.journal_authority')})`
      : '';
  return [
    [
      'runs',
      `SELECT 1 FROM runs WHERE state NOT IN ('finished','cancelled','errored') AND id NOT IN (${stuckRuns}) LIMIT 1`,
    ],
    [
      'exports',
      "SELECT 1 FROM export_jobs WHERE state NOT IN ('ready','failed','cancelled') OR execution_charged!=0 LIMIT 1",
    ],
    [
      'executions',
      `SELECT 1 FROM execution_records WHERE (execution_charged!=0
        OR (event_pending!=0 AND attempt_id NOT IN (${stuckAttempts})))${settled('execution_records.journal_authority')} LIMIT 1`,
    ],
    ['dispatch_outbox', `SELECT 1 FROM dispatch_outbox o WHERE 1=1${bound('o', 'attempt_id')} LIMIT 1`],
    ['input_uploads', "SELECT 1 FROM input_blobs WHERE state IN ('staging','publishing','deleting') LIMIT 1"],
    ['output_deletions', 'SELECT 1 FROM output_deletion_intents WHERE pending_files!=0 LIMIT 1'],
    [
      'output_sources',
      `SELECT 1 FROM execution_output_sources s WHERE NOT EXISTS(SELECT 1 FROM execution_output_finalizations f WHERE f.attempt_id=s.attempt_id)
        AND s.attempt_id NOT IN (${stuckAttempts})${bound('s', 'attempt_id')} LIMIT 1`,
    ],
    [
      'output_slots',
      `SELECT 1 FROM execution_output_slots s WHERE json_extract(s.slot_json,'$.p') NOT IN ('published','damaged')${carried}${bound('s', 'attempt_id')} LIMIT 1`,
    ],
    ['attempt_ownership', 'SELECT 1 FROM attempts WHERE foundation_owned!=1 AND generation IS NOT NULL LIMIT 1'],
  ];
}
/**
 * Unfinished work that no process owns while the services are stopped. An upgrade carries
 * it across: the sealed backup copies its rows and bytes, and the backend's startup recovery
 * resumes or finishes it exactly as after a restart. Cold quiescence still refuses it.
 */
const CARRIED_ACROSS_UPGRADE: ReadonlySet<string> = new Set(['input_uploads']);
/** Oldest metadata schema an offline upgrade accepts (the declared predecessor release). */
export const METADATA_UPGRADE_SOURCE_VERSION = 29;
export { METADATA_SCHEMA_VERSION };
/** The schema that added the agents table. */
const AGENTS_SCHEMA_VERSION = 64;
/** The schema that lets a damaged copy end its run. */
const DAMAGED_COPIES_SCHEMA_VERSION = 71;
function installationSchema(db: SqlConnection, installationId: string): number {
  if (!readOnlyConnection(db)) throw new StorageError('unavailable');
  const schema = metadataSchemaNumber(db);
  const row = db
    .prepare(
      "SELECT CASE WHEN length(CAST(id AS BLOB))=36 THEN id END id FROM settings WHERE scope_key='installation' LIMIT 2",
    )
    .all();
  if (row.length !== 1 || row[0]?.id !== installationId) throw new StorageError('conflict');
  return schema;
}
/** Every category that keeps a current installation from being cold, named; read-only. */
export function unfinishedColdWork(db: SqlConnection, installationId: string): readonly string[] {
  installationSchema(db, installationId);
  return named(METADATA_SCHEMA_VERSION)
    .filter(([, sql]) => db.prepare(sql).get() !== undefined)
    .map(([name]) => name);
}
/**
 * Offline caller owns both startup leases and the read-only connection, on either binding
 * (`dialect.ts`). No repair/refund.
 */
export function inspectColdMetadata(db: SqlConnection, installationId: string) {
  if (!readOnlyConnection(db) || metadataSchemaNumber(db) !== METADATA_SCHEMA_VERSION)
    throw new StorageError('unavailable');
  installationSchema(db, installationId);
  for (const [, sql] of named(METADATA_SCHEMA_VERSION)) if (db.prepare(sql).get()) throw new StorageError('conflict');
  return Object.freeze({ schema: METADATA_SCHEMA_VERSION, installationId, quiescence: 'cold-terminal-only' as const });
}
/**
 * Upgrade preflight: accepts the predecessor or current schema and names every
 * unfinished category a process still owns instead of stopping at the first.
 * Read-only; never migrates. A resume passes the schema its open operation started from.
 */
export function inspectColdMetadataForUpgrade(db: SqlConnection, installationId: string, sourceSchema?: number) {
  const schema = installationSchema(db, installationId);
  if (!Number.isSafeInteger(schema) || schema < METADATA_UPGRADE_SOURCE_VERSION || schema > METADATA_SCHEMA_VERSION)
    throw new StorageError('unavailable');
  const blockers = named(schema, sourceSchema)
    .filter(([name, sql]) => !CARRIED_ACROSS_UPGRADE.has(name) && db.prepare(sql).get() !== undefined)
    .map(([name]) => name);
  return Object.freeze({ schema, installationId, blockers: Object.freeze(blockers) });
}

export { scrubHistoricalCredentials } from '../schema.js';

export { readColdPublishedArtefacts, ARTEFACT_PAGE_OWNERS } from './artefacts.js';
export type { ArtefactCursor, ArtefactPage } from './artefacts.js';
/** The record and owner an `ArtefactPage` carries, for the installer's store move (decision 049). */
export type { OutputBinding } from '../../../../domain/output-owner/index.js';
export type { OutputFileRecord } from '../../../../ports/output-bytes.js';

export {
  readColdSettings,
  applyColdMemoryChange,
  applyColdOutputPoolChange,
  applyColdShareChange,
  applyColdRunTimeChange,
} from './capacity.js';
/** The connection cold readers take on either metadata binding (plan P6). */
export type { SqlConnection } from '../connection.js';
