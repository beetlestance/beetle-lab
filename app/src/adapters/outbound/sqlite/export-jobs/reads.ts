import type { SqlConnection, SqlOutputValue } from '../connection.js';
import { prepareK6SecretReferences } from '@beetle/contracts/engine-config/k6';
import { validateApi } from '@beetle/contracts/api';
import type { ExportJob, ExportJobPage, LatestRevisionExport } from '@beetle/contracts/api';
import type { ExportKey, ExportList } from '../../../../ports/exports.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy, lower, scopeKey, sha256, uuid } from '../input-values.js';
import { normalizedScope } from '../suites.js';
import type { Suites } from '../suites.js';
import { StorageError } from '../protocol.js';
import { attributedOne } from '../access/attribution.js';
import { storedJson } from '../stored-values.js';
import { currentExportDigest } from './environment.js';
export type ExportRow = Record<string, SqlOutputValue>;
const header = `id,organization_id,workspace_id,attempt_id,version,state,cancellation_requested,cancelled_by,reason,last_agent_report_at,
 CASE WHEN length(CAST(intent_json AS BLOB))<=32768 THEN intent_json END intent_json`;
/** Real indexed statement, also exercised by native EXPLAIN qualification. */
export const latestRevisionExportSql = `SELECT ${header} FROM export_jobs
 WHERE organization_id=? AND workspace_id=? AND revision_id=? AND coalesce(json_extract(environment_json,'$.id'),'')=?
 AND coalesce(json_extract(environment_json,'$.digest'),'')=? ORDER BY queue_order DESC LIMIT 1`;
/** Newest ready job only, through the partial ready index (migration 043); never a page or state scan. */
export const readyRevisionExportSql = `SELECT ${header} FROM export_jobs INDEXED BY exports_revision_ready
 WHERE organization_id=? AND workspace_id=? AND revision_id=? AND state='ready'
 AND coalesce(json_extract(environment_json,'$.id'),'')=? AND coalesce(json_extract(environment_json,'$.digest'),'')=?
 ORDER BY queue_order DESC LIMIT 1`;
/** A script made for one environment, or from other values, is never offered. */
const environmentOf = (key: ExportKey) => (key.environmentId === undefined ? '' : lower(key.environmentId));
export function projectExport(db: SqlConnection, row: ExportRow): ExportJob {
  if (typeof row.intent_json !== 'string') throw new StorageError('unavailable');
  const original = storedJson(row.intent_json) as ExportJob;
  let artifact: ExportJob['artifact'] = null;
  let madeAt: unknown = null;
  if (row.state === 'ready') {
    const file = db
      .prepare(
        `SELECT a.artifact_id,a.bytes,a.sha256,
 CASE WHEN length(CAST(s.source_json AS BLOB))<=75776
 AND json_type(s.source_json,'$.manifest.result.artifact.sealedAt')='text'
 AND length(CAST(json_extract(s.source_json,'$.manifest.result.artifact.sealedAt') AS BLOB))<=40
 THEN json_extract(s.source_json,'$.manifest.result.artifact.sealedAt') END made_at
 FROM export_artifacts a JOIN export_sources s ON s.export_id=a.export_id
 WHERE a.export_id=? AND a.phase='published' AND a.writer IS NULL AND a.identity IS NOT NULL AND a.offset=a.bytes`,
      )
      .get(row.id!);
    if (
      typeof file?.artifact_id !== 'string' ||
      typeof file.bytes !== 'number' ||
      typeof file.sha256 !== 'string' ||
      typeof file.made_at !== 'string'
    )
      throw new StorageError('unavailable');
    madeAt = file.made_at;
    artifact = {
      artifactId: file.artifact_id,
      bytes: file.bytes,
      sha256: file.sha256,
      name: 'suite.js',
      mediaType: 'text/javascript',
    };
  }
  const value = {
    ...original,
    version: row.version,
    state: row.state,
    cancellationRequested: row.cancellation_requested === 1,
    ...(row.cancelled_by === null ? {} : { cancelledBy: row.cancelled_by }),
    reason: row.reason,
    artifact,
    madeAt,
    lastAgentReportAt: row.last_agent_report_at,
  };
  const checked = validateApi('ExportJob', value);
  if (!checked.ok) throw new StorageError('unavailable');
  return attributedOne(db, 'export', checked.value, 'createdBy');
}
export class ExportReads {
  constructor(
    private readonly db: SqlConnection,
    private readonly suites: Suites,
  ) {}
  row(key: ExportKey): ExportRow {
    const scope = normalizedScope(key.scope);
    this.suites.workspace(scope);
    const row = this.db
      .prepare(`SELECT ${header} FROM export_jobs WHERE id=? AND organization_id=? AND workspace_id=?`)
      .get(lower(key.id), scope.organizationId, scope.workspaceId);
    if (!row) throw new StorageError('not_found');
    return row;
  }
  get(key: ExportKey): ExportJob {
    return projectExport(this.db, this.row(key));
  }
  latest(key: ExportKey): LatestRevisionExport {
    const scope = normalizedScope(key.scope);
    this.suites.workspace(scope);
    const revisionId = lower(key.id);
    const revision = this.db
      .prepare('SELECT 1 AS present FROM suite_revisions WHERE organization_id=? AND workspace_id=? AND id=?')
      .get(scope.organizationId, scope.workspaceId, revisionId);
    if (!revision) throw new StorageError('not_found');
    const row = this.db
      .prepare(latestRevisionExportSql)
      .get(scope.organizationId, scope.workspaceId, revisionId, environmentOf(key), this.digestOf(key));
    return { scope, revisionId, job: row ? projectExport(this.db, row) : null };
  }
  private digestOf(key: ExportKey): string {
    return currentExportDigest(this.db, this.suites, key);
  }
  /** Same refusal as export submission: a revision declaring secrets never has a script to read. */
  latestReady(key: ExportKey): LatestRevisionExport {
    const scope = normalizedScope(key.scope);
    this.suites.workspace(scope);
    const revisionId = lower(key.id);
    const revision = this.db
      .prepare(
        `SELECT CASE WHEN json_type(config_json,'$.secrets')='array'
 AND length(CAST(json_extract(config_json,'$.secrets') AS BLOB))<=131072 THEN json_extract(config_json,'$.secrets') END secrets
 FROM suite_revisions WHERE organization_id=? AND workspace_id=? AND id=?`,
      )
      .get(scope.organizationId, scope.workspaceId, revisionId);
    if (!revision) throw new StorageError('not_found');
    const secrets = prepareK6SecretReferences(
      typeof revision.secrets === 'string' ? storedJson(revision.secrets) : undefined,
    );
    // With environments the shared declarations are only names; a job that exists was admitted without secrets.
    requireRule(key.environmentId !== undefined || (secrets.ok && secrets.value.length === 0));
    const row = this.db
      .prepare(readyRevisionExportSql)
      .get(scope.organizationId, scope.workspaceId, revisionId, environmentOf(key), this.digestOf(key));
    return { scope, revisionId, job: row ? projectExport(this.db, row) : null };
  }
  list(query: ExportList): ExportJobPage {
    const scope = normalizedScope(query.scope);
    this.suites.workspace(scope);
    const cursor = after(query);
    const rows = this.db
      .prepare(
        `SELECT ${header} FROM export_jobs WHERE organization_id=? AND workspace_id=? AND id>? ORDER BY id LIMIT ?`,
      )
      .all(scope.organizationId, scope.workspaceId, cursor, query.limit + 1);
    const last = rows[query.limit - 1];
    const nextCursor =
      rows.length > query.limit && last
        ? Buffer.from(JSON.stringify({ identity: queryIdentity(query), after: last.id })).toString('base64url')
        : null;
    return { scope, items: rows.slice(0, query.limit).map((row) => projectExport(this.db, row)), nextCursor };
  }
}

function queryIdentity(query: ExportList): string {
  return sha256(JSON.stringify(['exports', scopeKey(query.scope), query.limit]));
}
function after(query: ExportList): string {
  if (query.cursor === undefined) return '';
  try {
    const cursor = boundedCopy(
      JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8')) as { identity: string; after: string },
      1024,
    );
    requireRule(cursor.identity === queryIdentity(query));
    uuid(cursor.after);
    return lower(cursor.after);
  } catch {
    throw new StorageError('invalid_input');
  }
}
