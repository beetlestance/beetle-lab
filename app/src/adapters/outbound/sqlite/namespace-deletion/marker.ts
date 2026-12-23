import type { SqlConnection } from '../connection.js';
import type { NamespaceEntity } from '../../../../ports/namespaces.js';
import type { NamespaceDeletionCommand } from '../../../../ports/namespace-deletion.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { storageFits } from '../../../../domain/settings/index.js';
import { claimableUsage } from '../agents/charge.js';
import { lower, scopeKey } from '../input-values.js';
import { storedInteger, storedUuid } from '../stored-values.js';
export function reserveNamespaceMarker(
  db: SqlConnection,
  command: NamespaceDeletionCommand,
  entity: NamespaceEntity,
): void {
  const usage = db.prepare('SELECT charged_bytes FROM installation_storage_usage WHERE id=1').get()?.charged_bytes;
  const limits = db
    .prepare(
      `SELECT json_extract(value_json,'$.pool.storageBytes') allocation,
    json_extract(value_json,'$.pool.freeSpaceReserveBytes') reserve FROM settings WHERE scope_key='installation'`,
    )
    .get();
  requireRule(
    storageFits({
      chargedBytes: claimableUsage(db, storedInteger(usage)),
      requestedBytes: 2048,
      allocationBytes: storedInteger(limits?.allocation),
      reserveBytes: storedInteger(limits?.reserve),
    }),
    'capacity_unavailable',
  );
  const settingsId = originalSettingsId(db, command, entity);
  db.prepare(
    'INSERT INTO namespace_deletions(id,kind,scope_key,version,root_id,settings_id,charged_bytes) VALUES(?,?,?,?,?,?,2048)',
  ).run(
    lower(entity.id),
    command.kind,
    scopeKey(command.request.scope),
    entity.version + 1,
    'rootFolderId' in entity ? entity.rootFolderId : null,
    settingsId,
  );
}

function originalSettingsId(db: SqlConnection, command: NamespaceDeletionCommand, entity: NamespaceEntity) {
  const owner =
    command.kind === 'folder'
      ? null
      : command.kind === 'organization'
        ? `organization:${lower(entity.id)}`
        : `workspace:${lower(command.request.scope.kind === 'organization' ? command.request.scope.organizationId : '')}:${lower(entity.id)}`;
  if (owner === null) return null;
  return storedUuid(db.prepare('SELECT id FROM settings WHERE scope_key=?').get(owner)?.id);
}
