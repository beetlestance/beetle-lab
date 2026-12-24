import { validateApi } from '@beetle/contracts/api';
import type { SettingsScope, WorkspaceScope } from '@beetle/contracts/api';
import { digestMutationIntent } from '../../../../application/namespaces/index.js';
import { requireRule } from '../../../../domain/namespaces/index.js';
import type { SqlConnection } from '../connection.js';
import { StorageError } from '../protocol.js';
import { transaction } from '../transaction.js';
import { sha256, uuid } from '../input-values.js';
import { readMutationReceipt, writeMutationReceipt } from '../mutation-receipts.js';
import { requireVisibleOrganization, requireVisibleWorkspace } from '../workspace-retirement/visibility.js';
import { getLocalValues, putLocalValues, putWorkspaceValues, workspaceEnvironments } from './additions.js';
import { archiveEnvironment, createEnvironment, updateEnvironment } from './change.js';
import type { ChangeContext } from './change.js';
import { ENVIRONMENT_DOCUMENT_BYTES, ENVIRONMENT_MESSAGE_BYTES } from './limits.js';
import type { EnvironmentOperation } from './limits.js';
import { personKey } from './person.js';
import { listEnvironments, readEnvironment } from './records.js';
import { countSecrets, deleteSecret, listSecrets, sealedSecrets, setSecret, useSecretKey } from './secrets.js';
import type { SecretChange } from '../../../../ports/secrets.js';

export { environmentOperation, captureEnvironmentOperation, captureEnvironmentReply } from './wire.js';
export { environmentClient, secretClient } from './client.js';
export { storedSecretRefs } from './secrets.js';
export { ENVIRONMENT_REPLY_BYTES } from './limits.js';
export type { EnvironmentOperation } from './limits.js';

type Args = Record<string, unknown>;
type Request = { scope: SettingsScope; requestId: string };
type Change = {
  schema: Parameters<typeof validateApi>[0];
  apply(context: ChangeContext, id: string, request: never): unknown;
};

const CHANGES: Readonly<Record<string, Change>> = {
  create: { schema: 'CreateEnvironmentRequest', apply: createEnvironment },
  update: { schema: 'UpdateEnvironmentRequest', apply: updateEnvironment },
  archive: { schema: 'ArchiveEnvironmentRequest', apply: archiveEnvironment },
  putWorkspace: {
    schema: 'PutWorkspaceValuesRequest',
    apply: (context, id, request) => putWorkspaceValues(context.db, id, request),
  },
  putLocal: {
    schema: 'PutLocalValuesRequest',
    apply: (context, id, request) => putLocalValues(context.db, id, request),
  },
};

function visible(db: SqlConnection, scope: SettingsScope): void {
  requireRule(scope.kind === 'organization' || scope.kind === 'workspace');
  requireVisibleOrganization(db, scope.organizationId);
  if (scope.kind === 'workspace') requireVisibleWorkspace(db, scope as WorkspaceScope);
}
/** One receipt-first transaction: a repeated request returns what the first one did. */
function change(context: ChangeContext, command: string, args: Args): unknown {
  const { db } = context;
  const { schema, apply } = CHANGES[command]!;
  const request = args.request as Request;
  requireRule(validateApi(schema, request).ok);
  visible(db, request.scope);
  const id = args.id as string;
  uuid(id);
  // A create's new identity is not part of what was asked for.
  // A person's own values: the receipt of one person's request never answers another's.
  const intent = {
    kind: command,
    request,
    ...(command === 'create' ? {} : { id }),
    ...(command === 'putLocal' ? { person: personKey() } : {}),
  };
  const receipted = { request, intentDigest: digestMutationIntent(intent, sha256) };
  const stored = readMutationReceipt(db, receipted, ENVIRONMENT_MESSAGE_BYTES);
  if (stored.kind === 'stored') return stored.value;
  const value = apply(context, id, request as never);
  return writeMutationReceipt(db, receipted, value, ENVIRONMENT_DOCUMENT_BYTES * 2);
}
const SECRET_CHANGES = { setSecret, deleteSecret } as const;
/** No receipt: an intent digest would keep a hash of the value. The version a change expects guards a repeat. */
function secret(context: ChangeContext, command: string, args: Args): unknown {
  const { db } = context;
  if (command === 'useSecretKey') return useSecretKey(args.keyId as string | null);
  if (command === 'countSecrets') return countSecrets(db);
  if (command === 'sealedSecrets') return sealedSecrets(db, args.organizationId as string, args.ids as string[]);
  const scope = (command === 'listSecrets' ? args.scope : (args.change as SecretChange).scope) as SettingsScope;
  visible(db, scope);
  const id = args.id as string;
  uuid(id);
  if (command === 'listSecrets') return listSecrets(db, scope as Parameters<typeof listSecrets>[1], id);
  return SECRET_CHANGES[command as keyof typeof SECRET_CHANGES](context, id, args.change as never);
}
const SECRET_COMMANDS = ['listSecrets', 'setSecret', 'deleteSecret', 'sealedSecrets', 'useSecretKey', 'countSecrets'];
function read(db: SqlConnection, command: string, args: Args): unknown {
  const scope = args.scope as SettingsScope & { organizationId: string };
  requireRule(validateApi(scope.kind === 'workspace' ? 'WorkspaceScope' : 'OrganizationScope', scope).ok);
  visible(db, scope);
  const id = args.id as string;
  if (command === 'list') return { scope, items: listEnvironments(db, scope.organizationId) };
  if (command === 'get') return readEnvironment(db, scope.organizationId, id);
  if (command === 'listWorkspace') return { scope, items: workspaceEnvironments(db, scope as WorkspaceScope) };
  if (command === 'getLocal') return getLocalValues(db, scope as Parameters<typeof getLocalValues>[1], id);
  throw new StorageError('invalid_input');
}
export function executeEnvironments(
  db: SqlConnection,
  operation: EnvironmentOperation,
  administrator: () => string,
): unknown {
  const { command, args } = operation;
  return transaction(db, () => {
    if (SECRET_COMMANDS.includes(command)) return secret({ db, administrator }, command, args);
    return Object.hasOwn(CHANGES, command) ? change({ db, administrator }, command, args) : read(db, command, args);
  });
}
