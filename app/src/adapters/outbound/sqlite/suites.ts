import { requireDatasetRows } from './dataset-rows.js';
import { requireInputTotal } from './run-offer.js';
import { attributedOne, recordAttribution } from './access/attribution.js';
import { sqlIntegerColumn } from './sql-columns.js';
import { StorageError } from './protocol.js';
import { captureSuiteRow, captureRevisionRow, suiteColumns, revisionProjection } from './suite-row.js';
import type { RevisionRunCount } from './suite-row.js';
import { normalizedScope } from './input-values.js';
import type { SqlConnection } from './connection.js';
import { writeNameGrams } from '../postgres/grams.js';
import { encodeJson } from '@beetle/contracts';
import { k6ConfigSchema } from '../execution-profiles/index.js';
import type {
  DeletionReceipt,
  Suite,
  SuiteRevision,
  WorkspaceScope,
  SuiteMetadataChanges,
} from '@beetle/contracts/api';
import type { SuiteCommand, SuiteKey } from '../../../ports/suites.js';
import { digestMutationIntent } from '../../../application/namespaces/index.js';
import { inputManifest, revisionDigest as digestOf } from '../../../domain/suites/index.js';
import { filePins, literalFiles } from '../../../domain/environments/index.js';
import { addressWarnings, revisionPart } from './suite-environments.js';
import type { CheckedPart } from './suite-environments.js';
import { requireRule, normalizedName, foldedName, nextVersion } from '../../../domain/namespaces/index.js';
import type { Entities } from './entities.js';
import { removeSuite } from './suite-deletion.js';
import { lower, sha256 } from './input.js';

export { normalizedScope } from './input-values.js';
interface SuiteMetadata {
  folder: string;
  name: string;
  description: string | null;
}
/** Omitted keeps the current description, null clears it, text follows name rules. */
function nextDescription(supplied: string | null | undefined, previous: Suite | undefined): string | null {
  if (supplied === undefined) return previous?.description ?? null;
  return supplied === null ? null : normalizedName(supplied, 280);
}
export class Suites {
  constructor(
    private readonly db: SqlConnection,
    private readonly entities: Entities,
    /** Installation administrator display name, read inside the caller's transaction. */
    private readonly administrator: () => string = () => 'Administrator',
  ) {}
  workspace(scope: WorkspaceScope) {
    return this.entities.workspace({ kind: 'organization', organizationId: scope.organizationId }, scope.workspaceId);
  }
  getSuite(key: SuiteKey): Suite {
    const scope = normalizedScope(key.scope);
    const row = this.db
      .prepare(`SELECT ${suiteColumns} FROM suites WHERE organization_id=? AND workspace_id=? AND id=?`)
      .get(scope.organizationId, scope.workspaceId, lower(key.id));
    requireRule(row !== undefined, 'not_found');
    return attributedOne(this.db, 'suite', captureSuiteRow(row, { scope, id: key.id }), 'createdBy');
  }
  getRevision(key: SuiteKey, count: RevisionRunCount = 'stored'): SuiteRevision {
    const scope = normalizedScope(key.scope);
    const projection = revisionProjection(count);
    const row = this.db
      .prepare(`SELECT ${projection} FROM suite_revisions WHERE organization_id=? AND workspace_id=? AND id=?`)
      .get(scope.organizationId, scope.workspaceId, lower(key.id));
    requireRule(row !== undefined, 'not_found');
    const revision = captureRevisionRow(row, { scope, id: key.id });
    // Intake reads copy the content only and never return the revision.
    return count === 'omit' ? revision : attributedOne(this.db, 'revision', revision, 'savedBy');
  }
  change(command: SuiteCommand): Suite | SuiteRevision | DeletionReceipt {
    if (command.kind === 'createSuiteRevision') return this.append(command);
    if (command.kind === 'deleteSuite') {
      const suite = this.getSuite({ scope: normalizedScope(command.request.scope), id: command.id });
      return removeSuite(this.db, suite, command);
    }
    return this.save(command);
  }
  private save(command: Extract<SuiteCommand, { kind: 'createSuite' | 'patchSuite' }>): Suite {
    const scope = normalizedScope(command.request.scope);
    const workspace = this.workspace(scope);
    const previous = command.kind === 'patchSuite' ? this.getSuite({ scope, id: command.id }) : undefined;
    if (previous && command.kind === 'patchSuite')
      requireRule(previous.version === command.request.expectedVersion, 'conflict');
    const folder = lower(command.request.folderId ?? previous?.folderId ?? workspace.rootFolderId);
    this.entities.folderRow(scope, folder);
    const name = normalizedName(command.request.name ?? previous!.name);
    const description = nextDescription(command.request.description, previous);
    if (previous)
      this.db
        .prepare('UPDATE suites SET folder_id=?,name=?,folded_name=?,description=?,version=? WHERE id=?')
        .run(folder, name, foldedName(name), description, nextVersion(previous.version), previous.id);
    else {
      recordAttribution(this.db, 'suite', command.id);
      this.db
        .prepare(
          `INSERT INTO suites(id,organization_id,workspace_id,folder_id,name,folded_name,description,version)
      VALUES (?,?,?,?,?,?,?,1)`,
        )
        .run(lower(command.id), scope.organizationId, scope.workspaceId, folder, name, foldedName(name), description);
    }
    this.writeGrams(scope, command.id, name, previous);
    return this.getSuite({ scope, id: command.id });
  }
  /** History grams of the suite name (PostgreSQL only; SQLite triggers keep them). */
  private writeGrams(scope: WorkspaceScope, id: string, name: string, previous: Suite | undefined): void {
    const owner = { ...scope, kind: 'suite' as const, entityId: lower(id) };
    const change = previous
      ? { kind: 'update' as const, previous: foldedName(previous.name) }
      : { kind: 'insert' as const };
    writeNameGrams(this.db, owner, foldedName(name), change);
  }
  private append(command: Extract<SuiteCommand, { kind: 'createSuiteRevision' }>): SuiteRevision {
    const scope = normalizedScope(command.request.scope);
    const suite = this.getSuite({ scope, id: command.suiteId });
    requireRule(suite.version === command.request.expectedVersion, 'conflict');
    const metadata = command.request.metadata ? this.metadata(scope, suite, command.request.metadata) : null;
    const config = command.request.config;
    const checked = this.part(scope, suite, command);
    const environments = checked?.part;
    if (!environments) {
      requireRule(k6ConfigSchema.validate(config));
      requireInputTotal(config);
    }
    // With environments the configuration holds variables; each environment's filled one was checked above.
    const manifest = environments
      ? inputManifest(literalFiles(config), filePins(environments.files))
      : inputManifest(config);
    this.requirePublished(scope, manifest);
    if (!environments) requireDatasetRows(this.db, scope, config);
    const ordinal = this.nextOrdinal(scope, suite.id);
    let canonicalConfig = '';
    digestMutationIntent(config, (text) => {
      canonicalConfig = text;
      return sha256(text);
    });
    const digest = digestOf(config, manifest, environments, (value) => digestMutationIntent(value, sha256));
    const message = command.request.message === undefined ? null : normalizedName(command.request.message, 280);
    this.db
      .prepare(
        `INSERT INTO suite_revisions(id,suite_id,organization_id,workspace_id,ordinal,digest,config_json,input_manifest_json,
      saved_at,message,saved_by,environments_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        lower(command.id),
        suite.id,
        scope.organizationId,
        scope.workspaceId,
        ordinal,
        digest,
        canonicalConfig,
        encodeJson(manifest, 65536),
        command.savedAt,
        message,
        normalizedName(this.administrator()),
        environments ? encodeJson(environments, 1048576) : null,
      );
    const insertPin = this.db.prepare('INSERT INTO revision_input_pins VALUES(?,?,?,?,?,?)');
    for (const pin of manifest)
      insertPin.run(lower(command.id), scope.organizationId, scope.workspaceId, pin.id, pin.sha256, pin.bytes);
    recordAttribution(this.db, 'revision', command.id);
    this.makeCurrent(scope, suite, command.id, metadata);
    return this.reply(scope, command.id, checked);
  }
  /** The suite points at the new revision, with any change of its details saved with it. */
  private makeCurrent(scope: WorkspaceScope, suite: Suite, revisionId: string, metadata: SuiteMetadata | null): void {
    const version = nextVersion(suite.version);
    if (metadata)
      this.db
        .prepare(
          `UPDATE suites SET current_revision_id=?,version=?,folder_id=?,name=?,folded_name=?,description=?
      WHERE organization_id=? AND workspace_id=? AND id=?`,
        )
        .run(
          lower(revisionId),
          version,
          metadata.folder,
          metadata.name,
          foldedName(metadata.name),
          metadata.description,
          scope.organizationId,
          scope.workspaceId,
          suite.id,
        );
    if (metadata) {
      const owner = { ...scope, kind: 'suite' as const, entityId: suite.id };
      writeNameGrams(this.db, owner, foldedName(metadata.name), { kind: 'update', previous: foldedName(suite.name) });
    } else
      this.db
        .prepare('UPDATE suites SET current_revision_id=?,version=? WHERE id=?')
        .run(lower(revisionId), version, suite.id);
  }
  private requirePublished(scope: WorkspaceScope, manifest: ReturnType<typeof inputManifest>): void {
    for (const pin of manifest) {
      const row = this.db
        .prepare(
          `SELECT id FROM input_blobs WHERE organization_id=? AND workspace_id=?
        AND id=? AND sha256=? AND bytes=? AND state='published'`,
        )
        .get(scope.organizationId, scope.workspaceId, pin.id, pin.sha256, pin.bytes);
      requireRule(row !== undefined, 'not_found');
    }
  }
  /** The saved revision; with environments, what would still refuse a run goes with the reply to the save. */
  private reply(scope: WorkspaceScope, id: string, checked: CheckedPart | undefined): SuiteRevision {
    const revision = this.getRevision({ scope, id }, 'new');
    if (!checked) return revision;
    const warnings = [...checked.warnings, ...addressWarnings(this.db, this, scope, revision)].slice(0, 32);
    return warnings.length ? { ...revision, warnings } : revision;
  }
  private part(scope: WorkspaceScope, suite: Suite, command: Extract<SuiteCommand, { kind: 'createSuiteRevision' }>) {
    const current = suite.currentRevisionId
      ? this.getRevision({ scope, id: suite.currentRevisionId }, 'omit').environments
      : undefined;
    const { config, environments: sent } = command.request;
    return revisionPart(this.db, { scope, config, sent, previous: current });
  }
  private metadata(scope: WorkspaceScope, suite: Suite, change: SuiteMetadataChanges): SuiteMetadata {
    const folder = lower(change.folderId ?? suite.folderId);
    this.entities.folderRow(scope, folder);
    const name = change.name === undefined ? suite.name : normalizedName(change.name);
    const occupied = this.db
      .prepare(
        `SELECT 1 AS occupied FROM suites WHERE organization_id=? AND workspace_id=?
      AND folder_id=? AND folded_name=? AND id<>? LIMIT 1`,
      )
      .get(scope.organizationId, scope.workspaceId, folder, foldedName(name), suite.id);
    if (occupied) throw new StorageError('suite_name_conflict');
    return { folder, name, description: nextDescription(change.description, suite) };
  }
  private nextOrdinal(scope: WorkspaceScope, suiteId: string): number {
    const row = this.db
      .prepare(
        `SELECT ${sqlIntegerColumn('ordinal')} FROM suite_revisions
      WHERE organization_id=? AND workspace_id=? AND suite_id=? ORDER BY suite_revisions.ordinal DESC LIMIT 1`,
      )
      .get(scope.organizationId, scope.workspaceId, suiteId);
    if (row === undefined) return 1;
    if (typeof row.ordinal !== 'number' || !Number.isSafeInteger(row.ordinal) || row.ordinal < 1)
      throw new StorageError('unavailable');
    return nextVersion(row.ordinal);
  }
}
