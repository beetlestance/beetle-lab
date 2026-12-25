import type { SqlConnection } from '../connection.js';
import { transaction } from '../transaction.js';
import { StorageError } from '../protocol.js';
import type { AccessOperation } from './wire.js';
import * as principals from './principals.js';
import * as directory from './directory.js';
import * as grants from './grants.js';
import * as members from './members.js';
import * as serviceAccounts from './service-accounts.js';
import * as tokens from './tokens.js';
import * as connections from './connections.js';
import { listAudit, pruneAudit } from './audit-log.js';
import { audit, loadPrincipal } from './common.js';
import type {
  Actor,
  AuditFilter,
  Identity,
  MachineClaims,
  MemberChange,
  MemberRef,
  NewSession,
  OwnerClaim,
} from '../../../../ports/access.js';
import type { PrincipalKind, WorkspaceRole } from '../../../../domain/access/index.js';

export {
  accessOperation,
  captureAccessOperation,
  captureAccessReply,
  ACCESS_MESSAGE_BYTES,
  ACCESS_REPLY_BYTES,
} from './wire.js';
export type { AccessOperation } from './wire.js';

type Args = Record<string, unknown>;
type Handler = (db: SqlConnection, a: Args) => unknown;
const as = <T>(value: unknown) => value as T;

const handlers: Record<string, Handler> = {
  authSession: (db, a) => principals.authSession(db, as(a.digest), as(a.now)),
  authToken: (db, a) => principals.authToken(db, as(a.digest), as(a.now)),
  authMachine: (db, a) => principals.authMachine(db, as<MachineClaims>(a.claims), as(a.now)),
  signIn: (db, a) =>
    principals.signIn(db, as<Identity>(a.identity), as<OwnerClaim>(a.claim), as<NewSession>(a.session), as(a.now)),
  logout: (db, a) => principals.logout(db, as(a.digest)),
  ensureLocalOwner: (db, a) => principals.ensureLocalOwner(db, as(a.now)),
  dropLocalManage: (db, a) => principals.dropLocalManage(db, as(a.now)),
  principal: (db, a) => loadPrincipal(db, as<PrincipalKind>(a.kind), as(a.id)),
  listUsers: (db) => directory.listUsers(db),
  patchUser: (db, a) => directory.patchUser(db, as<Actor>(a.actor), as(a.userId), as(a.change), as(a.now)),
  transferOwnership: (db, a) => directory.transferOwnership(db, as<Actor>(a.actor), as(a.userId), as(a.now)),
  ownerClaimed: (db) => directory.ownerClaimed(db),
  listServiceAccounts: (db) => serviceAccounts.listServiceAccounts(db),
  createServiceAccount: (db, a) =>
    serviceAccounts.createServiceAccount(db, as<Actor>(a.actor), as(a.input), as(a.id), as(a.now)),
  patchServiceAccount: (db, a) =>
    serviceAccounts.patchServiceAccount(db, as<Actor>(a.actor), as(a.id), as(a.change), as(a.now)),
  deleteServiceAccount: (db, a) => serviceAccounts.deleteServiceAccount(db, as<Actor>(a.actor), as(a.id), as(a.now)),
  listSeenMachines: (db) => serviceAccounts.listSeenMachines(db),
  listWorkspaceAccess: (db, a) => grants.listWorkspaceAccess(db, as(a.workspaceId)),
  putGrant: (db, a) =>
    grants.putGrant(
      db,
      as<Actor>(a.actor),
      as<{ kind: PrincipalKind; principalId: string; workspaceId: string; role: WorkspaceRole }>(a.grant),
      as(a.now),
    ),
  deleteGrant: (db, a) =>
    grants.deleteGrant(
      db,
      as<Actor>(a.actor),
      as<{ kind: PrincipalKind; principalId: string; workspaceId: string }>(a.grant),
      as(a.now),
    ),
  listMembers: (db, a) => members.listMembers(db, as(a.organizationId)),
  addMember: (db, a) =>
    members.addMember(
      db,
      { actor: as<Actor>(a.actor), now: as(a.now) },
      as(a.organizationId),
      as(a.email),
      as<MemberChange>(a.change),
    ),
  changeMember: (db, a) =>
    members.changeMember(
      db,
      { actor: as<Actor>(a.actor), now: as(a.now) },
      as<MemberRef>(a.member),
      as<MemberChange>(a.change),
    ),
  removeMember: (db, a) =>
    members.removeMember(db, { actor: as<Actor>(a.actor), now: as(a.now) }, as<MemberRef>(a.member)),
  listTokens: (db, a) => tokens.listTokens(db, as(a.userId)),
  createToken: (db, a) => tokens.createToken(db, as<Actor>(a.actor), as(a.token), as(a.now)),
  revokeToken: (db, a) => tokens.revokeToken(db, as<Actor>(a.actor), as(a.tokenId), as(a.onlyUserId), as(a.now)),
  getClient: (db, a) => connections.getClient(db, as(a.id)),
  createConnection: (db, a) => connections.createConnection(db, as<Actor>(a.actor), as(a.connection), as(a.now)),
  refreshConnection: (db, a) => connections.refreshConnection(db, as(a.refresh), as(a.now)),
  recordAudit: (db, a) => audit(db, as<Actor>(a.actor), as(a.entry), as(a.now)),
  pruneAudit: (db, a) => pruneAudit(db, as(a.now)),
  listAudit: (db, a) => listAudit(db, as(a.before), as(a.limit), as<AuditFilter>(a.filter)),
};

/** Asks for the cancel of a changed account's runs; passed in, since the run modules import this one. */
export type AccountRuns = (db: SqlConnection, accountId: string) => void;
/** A store that was given none cannot take a permission away: the change fails and rolls back. */
const noRunsHere: AccountRuns = () => {
  throw new StorageError('invalid_input');
};
/** The service account whose permission a command may take away, if it is such a command. */
function accountChanged({ command, args }: AccessOperation): string | null {
  if (command === 'patchServiceAccount' || command === 'deleteServiceAccount') return args.id as string;
  const grant = (args.grant ?? args.member) as { kind: PrincipalKind; principalId: string } | undefined;
  if (!grant) return null;
  return grant.kind === 'service_account' ? grant.principalId : null;
}
const refused = (result: unknown): boolean => !!result && typeof result === 'object' && 'refused' in result;

/** Decision 077: the installation's users, grants, sessions, personal tokens and audit rows; one transaction a call. */
export class Access {
  constructor(
    private readonly db: SqlConnection,
    private readonly stopAccountRuns: AccountRuns = noRunsHere,
  ) {}
  execute(operation: AccessOperation): unknown {
    const handler = handlers[operation.command];
    if (!handler) throw new StorageError('invalid_input');
    return transaction(this.db, () => {
      const result = handler(this.db, operation.args) ?? null;
      const account = refused(result) ? null : accountChanged(operation);
      if (account !== null) this.stopAccountRuns(this.db, account.toLowerCase());
      return result;
    });
  }
}
