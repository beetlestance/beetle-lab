import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { captureExportExpectation } from '@beetle/contracts';
import { captureEventBinding } from '../../../../domain/events/index.js';
import { captureOutputBinding } from '../../../../domain/output-owner/index.js';
import type { OutputBinding } from '../../../../domain/output-owner/index.js';
import type { OutputArtifactState } from '../../../../ports/output-custody.js';
import type { OutputFileRecord } from '../../../../ports/output-bytes.js';
import { loadOutput } from '../output-custody/load.js';
import { decodeArtifact } from '../output-custody/slot.js';
import { StorageError } from '../protocol.js';

/** Where a page of published artefacts continues: run attempts first, then exports, by ID. */
export interface ArtefactCursor {
  readonly lane: 'runs' | 'exports';
  readonly after: string | null;
}
export interface ArtefactPage {
  readonly records: readonly OutputFileRecord<OutputBinding>[];
  readonly next: ArtefactCursor | null;
}
/** Owners per page: at most 128 run artefacts each, one export artefact each. */
export const ARTEFACT_PAGE_OWNERS = 64;
type Row = Record<string, SqlOutputValue>;

function evidence(condition: unknown): asserts condition {
  if (!condition) throw new StorageError('unavailable');
}
function published(artifact: OutputArtifactState): boolean {
  return (
    artifact.phase === 'published' &&
    artifact.writer === null &&
    artifact.identity !== null &&
    artifact.offset === artifact.bytes
  );
}
/**
 * Run attempts with retained output sources, excluding runs whose output deletion is recorded
 * (their files are gone once its pending count is zero, which quiescence requires).
 */
function runRows(db: SqlConnection, after: string | null): Row[] {
  return db
    .prepare(
      `SELECT t.id attempt_id,t.run_id,t.organization_id,t.workspace_id,t.intent_digest,t.generation,
      e.acknowledged_generation,e.journal_authority,e.intent_digest retained_digest,e.run_id retained_run
      FROM execution_output_sources s JOIN attempts t ON t.id=s.attempt_id JOIN execution_records e ON e.attempt_id=t.id
      WHERE s.attempt_id>? AND NOT EXISTS(SELECT 1 FROM output_deletion_intents d WHERE d.attempt_id=s.attempt_id)
      ORDER BY s.attempt_id LIMIT ?`,
    )
    .all(after ?? '', ARTEFACT_PAGE_OWNERS);
}
function runRecords(db: SqlConnection, row: Row): OutputFileRecord<OutputBinding>[] {
  evidence(row.generation === 1 && row.acknowledged_generation === 1);
  evidence(row.retained_digest === row.intent_digest && row.retained_run === row.run_id);
  const binding = captureEventBinding({
    key: {
      runId: row.run_id,
      attempt: {
        organizationId: row.organization_id,
        workspaceId: row.workspace_id,
        attemptId: row.attempt_id,
        intentDigest: row.intent_digest,
        generation: 1,
      },
    },
    journalAuthority: row.journal_authority,
  });
  const state = loadOutput(db, binding);
  // A damaged artifact was never published, so there is no file of it to read or move.
  evidence(state.kind === 'adopted' && state.artifacts.every((a) => a.phase === 'damaged' || published(a)));
  return state.artifacts.filter(published).map((artifact) => Object.freeze({ binding, artifact }));
}
function exportRows(db: SqlConnection, after: string | null): Row[] {
  return db
    .prepare(
      `SELECT j.id,j.organization_id,j.workspace_id,j.attempt_id,j.intent_digest,j.assignment_digest,
      j.maximum_build_bytes,j.journal_authority,a.artifact_id,a.token,a.bytes,a.sha256,a.offset,a.phase,
      a.identity,a.writer,a.version
      FROM export_artifacts a JOIN export_jobs j ON j.id=a.export_id
      WHERE a.export_id>? ORDER BY a.export_id LIMIT ?`,
    )
    .all(after ?? '', ARTEFACT_PAGE_OWNERS);
}
/** The export binding exactly as the export store builds it for publication (`originals.ts`). */
function exportRecord(row: Row): OutputFileRecord<OutputBinding> {
  evidence(typeof row.journal_authority === 'string');
  const scope = { organizationId: row.organization_id, workspaceId: row.workspace_id };
  const expectation = captureExportExpectation({
    exportId: row.id,
    attemptId: row.attempt_id,
    ...scope,
    assignmentDigest: row.assignment_digest,
    maximumBuildBytes: row.maximum_build_bytes,
  });
  const binding = captureOutputBinding({
    purpose: 'standalone_export',
    key: {
      exportId: row.id,
      attempt: { attemptId: row.attempt_id, ...scope, generation: 1, intentDigest: row.intent_digest },
    },
    journalAuthority: row.journal_authority,
    expectation,
  });
  const artifact = decodeArtifact({
    ordinal: 0,
    artifactId: row.artifact_id,
    token: row.token,
    bytes: row.bytes,
    sha256: row.sha256,
    offset: row.offset,
    phase: row.phase,
    identity: row.identity,
    writer: row.writer,
    version: row.version,
  });
  evidence(published(artifact));
  return Object.freeze({ binding, artifact });
}
function strict<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('unavailable', [], { cause: error });
  }
}
/**
 * One page of every published artefact (run output slots, then export artefacts) for a store
 * move (decision 049). The offline caller holds both startup leases and quiescence, so every
 * slot must be published; anything else is `unavailable`. Read-only; never repairs.
 */
export function readColdPublishedArtefacts(db: SqlConnection, cursor: ArtefactCursor): ArtefactPage {
  return strict(() => {
    if (cursor.lane === 'runs') {
      const rows = runRows(db, cursor.after);
      const records = rows.flatMap((row) => runRecords(db, row));
      const last = rows.at(-1)?.attempt_id;
      const next: ArtefactCursor =
        rows.length < ARTEFACT_PAGE_OWNERS ? { lane: 'exports', after: null } : { lane: 'runs', after: String(last) };
      return Object.freeze({ records, next });
    }
    const rows = exportRows(db, cursor.after);
    const records = rows.map(exportRecord);
    const last = rows.at(-1)?.id;
    return Object.freeze({
      records,
      next: rows.length < ARTEFACT_PAGE_OWNERS ? null : { lane: 'exports' as const, after: String(last) },
    });
  });
}
