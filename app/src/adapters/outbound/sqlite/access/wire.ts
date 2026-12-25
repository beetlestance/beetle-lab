import { encodeJson } from '@beetle/contracts';
import { requireRule } from '../../../../domain/namespaces/index.js';
import { boundedCopy } from '../input-values.js';
import { ACCESS_MESSAGE_BYTES, ACCESS_REPLY_BYTES, MEMBER_WORKSPACES } from './limits.js';
import type { AccessOperation } from './limits.js';

export type { AccessOperation } from './limits.js';
export { ACCESS_MESSAGE_BYTES, ACCESS_REPLY_BYTES } from './limits.js';

type Check = (value: unknown) => boolean;
const text =
  (max: number, min = 1): Check =>
  (v) =>
    typeof v === 'string' && v.length >= min && v.length <= max && !/\p{Cc}/u.test(v);
const uuid: Check = (v) =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const ts: Check = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v);
const digest: Check = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
const bool: Check = (v) => typeof v === 'boolean';
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === 'string' && values.includes(v);
const permissionList: Check = (v) =>
  Array.isArray(v) && v.length <= 5 && v.every(oneOf('read', 'run', 'edit', 'settings', 'agents'));
const uuidList: Check = (v) => Array.isArray(v) && v.length <= 32 && v.every(uuid);
const nullable =
  (check: Check): Check =>
  (v) =>
    v === null || check(v);
const int =
  (max: number): Check =>
  (v) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const optional = (check: Check): Check & { optional: true } =>
  Object.assign((v: unknown) => check(v), { optional: true as const });
const shape =
  (spec: Record<string, Check>): Check =>
  (v) =>
    closed(v, spec);

function closed(value: unknown, spec: Record<string, Check>): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((key) => !Object.hasOwn(spec, key))) return false;
  return Object.entries(spec).every(([key, check]) =>
    Object.hasOwn(record, key) ? check(record[key]) : 'optional' in check && check.optional === true,
  );
}
const actor = shape({
  kind: oneOf('user', 'service_account', 'system'),
  id: nullable(uuid),
  name: nullable(text(256)),
  via: oneOf('local', 'session', 'token', 'idp_token'),
  tokenId: optional(uuid),
});
const kind = oneOf('user', 'service_account');
const workspaceRole = oneOf('viewer', 'executor', 'editor');
const member = shape({ kind, principalId: uuid, organizationId: uuid });
const memberChange = shape({
  role: optional((v) => v === null || v === 'admin' || workspaceRole(v)),
  workspaces: optional(
    (v) =>
      Array.isArray(v) &&
      v.length <= MEMBER_WORKSPACES &&
      v.every(shape({ workspaceId: uuid, role: nullable(workspaceRole) })),
  ),
});
const entry = shape({
  action: text(64),
  targetKind: nullable(text(32)),
  targetId: nullable(text(64)),
  workspaceId: nullable(uuid),
  detail: nullable(text(512)),
});
const claims = shape({
  issuer: text(1024),
  subject: text(255),
  clientId: nullable(text(255)),
  displayName: nullable(text(256)),
});
const identity = shape({
  issuer: text(1024),
  subject: text(255),
  email: nullable(text(254, 3)),
  emailVerified: bool,
  name: nullable(text(256)),
});

const client = shape({
  id: uuid,
  name: text(128),
  redirectUris: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 5 && v.every(text(512)),
});
const secrets = { accessDigest: digest, accessExpiresAt: ts, refreshDigest: digest };
const connection = shape({
  ...secrets,
  id: uuid,
  userId: uuid,
  client,
  name: text(128),
  familyDigest: digest,
  expiresAt: ts,
  permissions: permissionList,
});
const refresh = shape({ clientId: uuid, familyDigest: digest, refreshDigest: digest, next: shape(secrets) });

const specs: Record<string, Record<string, Check>> = {
  getClient: { id: uuid },
  createConnection: { actor, connection, now: ts },
  refreshConnection: { refresh, now: ts },
  authSession: { digest, now: ts },
  authToken: { digest, now: ts },
  authMachine: { claims, now: ts },
  signIn: {
    identity,
    claim: shape({ issuer: text(1024), email: text(254, 3) }),
    session: shape({ digest, csrfToken: digest, expiresAt: ts }),
    now: ts,
  },
  logout: { digest },
  ensureLocalOwner: { now: ts },
  dropLocalManage: { now: ts },
  principal: { kind, id: uuid },
  listUsers: {},
  patchUser: {
    actor,
    userId: uuid,
    change: shape({ role: optional(oneOf('admin', 'none')), disabled: optional(bool) }),
    now: ts,
  },
  transferOwnership: { actor, userId: uuid, now: ts },
  ownerClaimed: {},
  listServiceAccounts: {},
  createServiceAccount: {
    actor,
    input: shape({
      name: text(128),
      description: text(512, 0),
      subject: optional(text(255)),
      clientId: optional(text(255)),
    }),
    id: uuid,
    now: ts,
  },
  patchServiceAccount: {
    actor,
    id: uuid,
    change: shape({
      name: optional(text(128)),
      description: optional(text(512, 0)),
      disabled: optional(bool),
      protectedEnvironmentIds: optional(uuidList),
      expectedProtectedEnvironmentIds: optional(uuidList),
    }),
    now: ts,
  },
  deleteServiceAccount: { actor, id: uuid, now: ts },
  listSeenMachines: {},
  listWorkspaceAccess: { workspaceId: uuid },
  putGrant: { actor, grant: shape({ kind, principalId: uuid, workspaceId: uuid, role: workspaceRole }), now: ts },
  deleteGrant: { actor, grant: shape({ kind, principalId: uuid, workspaceId: uuid }), now: ts },
  listMembers: { organizationId: uuid },
  addMember: { actor, organizationId: uuid, email: text(254, 3), change: memberChange, now: ts },
  changeMember: { actor, member, change: memberChange, now: ts },
  removeMember: { actor, member, now: ts },
  listTokens: { userId: nullable(uuid) },
  createToken: {
    actor,
    token: shape({
      id: uuid,
      userId: uuid,
      name: text(128),
      prefix: text(16),
      digest,
      expiresAt: ts,
      permissions: permissionList,
    }),
    now: ts,
  },
  revokeToken: { actor, tokenId: uuid, onlyUserId: nullable(uuid), now: ts },
  recordAudit: { actor, entry, now: ts },
  pruneAudit: { now: ts },
  listAudit: {
    before: nullable(int(Number.MAX_SAFE_INTEGER)),
    limit: int(200),
    filter: shape({ actorId: nullable(uuid), action: nullable(text(64)), workspaceId: nullable(uuid) }),
  },
};
export const ACCESS_COMMANDS: readonly string[] = Object.keys(specs);

export function accessOperation(input: unknown): input is AccessOperation {
  const descriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'kind') : undefined;
  return !!descriptor && 'value' in descriptor && descriptor.value === 'access';
}
/** Closed message: exactly kind, command, args (and a positive messageId the transport adds). */
export function captureAccessOperation(input: unknown): AccessOperation {
  const value = boundedCopy(input, ACCESS_MESSAGE_BYTES) as AccessOperation & { messageId?: number };
  requireRule(accessOperation(value));
  const { messageId, ...rest } = value;
  if (messageId !== undefined) requireRule(Number.isSafeInteger(messageId) && messageId > 0);
  requireRule(Object.keys(rest).length === 3 && typeof rest.command === 'string' && Object.hasOwn(specs, rest.command));
  requireRule(closed(rest.args, specs[rest.command]!));
  return { kind: 'access', command: rest.command, args: rest.args };
}
export function captureAccessReply(value: unknown): unknown {
  return JSON.parse(encodeJson(value, ACCESS_REPLY_BYTES));
}
