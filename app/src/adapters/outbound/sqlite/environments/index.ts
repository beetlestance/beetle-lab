import { validateApi } from '@beetle/contracts/api';
import type { Environment, WorkspaceScope } from '@beetle/contracts/api';
import { digestMutationIntent } from '../../../../application/namespaces/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { transaction } from '../transaction.js';
import { sha256, uuid } from '../input-values.js';
import { readMutationReceipt, writeMutationReceipt } from '../mutation-receipts.js';
import { requireVisibleOrganization, requireVisibleWorkspace } from '../workspace-retirement/visibility.js';
import { archiveEnvironment, createEnvironment, updateEnvironment } from './change.js';
import type { ChangeContext } from './change.js';
import { ENVIRONMENT_DOCUMENT_BYTES, ENVIRONMENT_MESSAGE_BYTES } from './limits.js';
import type { EnvironmentOperation } from './limits.js';
import { listEnvironments, readEnvironment } from './records.js';

export { environmentOperation, captureEnvironmentOperation, captureEnvironmentReply } from './wire.js';
export { environmentClient } from './client.js';
export { ENVIRONMENT_REPLY_BYTES } from './limits.js';
export type { EnvironmentOperation } from './limits.js';

const SCHEMAS = {
  create: 'CreateEnvironmentRequest',
  update: 'UpdateEnvironmentRequest',
  archive: 'ArchiveEnvironmentRequest',
} as const;
const changes = { create: createEnvironment, update: updateEnvironment, archive: archiveEnvironment };

function visible(db: SqlConnection, scope: WorkspaceScope): WorkspaceScope {
  requireRule(validateApi('WorkspaceScope', scope).ok);
  requireVisibleOrganization(db, scope.organizationId);
  requireVisibleWorkspace(db, scope);
  return scope;
}
/** One receipt-first transaction: a repeated request returns what the first one did. */
function change(context: ChangeContext, command: keyof typeof changes, args: Record<string, unknown>): unknown {
  const { db } = context;
  const request = args.request as Parameters<(typeof changes)['update']>[2] & { requestId: string };
  requireRule(validateApi(SCHEMAS[command], request).ok);
  visible(db, request.scope);
  const id = args.id as string;
  uuid(id);
  // A create's new identity is not part of what was asked for.
  const intent = { kind: command, request, ...(command === 'create' ? {} : { id }) };
  const receipted = { request, intentDigest: digestMutationIntent(intent, sha256) };
  const stored = readMutationReceipt(db, receipted, ENVIRONMENT_MESSAGE_BYTES);
  if (stored.kind === 'stored') return stored.value as Environment;
  const value = changes[command](context, id, request as never);
  return writeMutationReceipt(db, receipted, value, ENVIRONMENT_DOCUMENT_BYTES * 2);
}
export function executeEnvironments(
  db: SqlConnection,
  operation: EnvironmentOperation,
  administrator: () => string,
): unknown {
  const { command, args } = operation;
  return transaction(db, () => {
    const scope = args.scope as WorkspaceScope;
    if (command === 'list') return { scope, items: listEnvironments(db, visible(db, scope)) };
    if (command === 'get') return readEnvironment(db, visible(db, scope), args.id as string);
    if (command === 'create' || command === 'update' || command === 'archive')
      return change({ db, administrator }, command, args);
    throw new StorageError('invalid_input');
  });
}
