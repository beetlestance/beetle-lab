import type {
  AccessRefusal,
  AccessVia,
  InstallationRole,
  OrganizationRole,
  PrincipalKind,
  PrincipalRecord,
  TokenPermission,
  WorkspaceRole,
} from '../domain/access/index.js';
export type { AccessRefusal, PrincipalRecord } from '../domain/access/index.js';

/** Who acted; recorded on every change. */
export interface Actor {
  readonly kind: PrincipalKind | 'system';
  readonly id: string | null;
  readonly name: string | null;
  readonly via: AccessVia;
  /** Decision 079: the personal token that acted. */
  readonly tokenId?: string;
}
export interface UserRow {
  readonly id: string;
  readonly issuer: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly installationRole: InstallationRole;
  readonly disabled: boolean;
  readonly createdAt: string;
  readonly lastSignInAt: string | null;
  /** Roles on single workspaces. */
  readonly grantCount: number;
  /** Organisations they have any role in; with none they see nothing yet. */
  readonly organizationCount: number;
  /** The first 3 by name; the role is null when it is held on some workspaces only. */
  readonly organizations: readonly {
    readonly id: string;
    readonly name: string;
    readonly role: OrganizationRole | null;
  }[];
}
export interface ServiceAccountRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly subject: string | null;
  readonly clientId: string | null;
  readonly disabled: boolean;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly grantCount: number;
  readonly organizationGrantCount: number;
  /** Decision 094: the protected environments it may run; none unless an Owner or Admin chose them. */
  readonly protectedEnvironmentIds: string[];
}
export interface SeenMachineRow {
  readonly subject: string;
  readonly clientId: string | null;
  readonly displayName: string | null;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly attempts: number;
}
export interface WorkspaceAccessRow {
  readonly principalKind: PrincipalKind;
  readonly principalId: string;
  readonly name: string | null;
  readonly detail: string | null;
  readonly disabled: boolean;
  /** Held on this workspace itself, and on its organisation; the higher one counts. At least one is set. */
  readonly role: WorkspaceRole | null;
  readonly organizationRole: OrganizationRole | null;
  readonly grantedAt: string;
}
/** Decision 100: one person or service account of an organisation. */
export interface MemberRow {
  readonly principalKind: PrincipalKind;
  readonly principalId: string;
  readonly name: string | null;
  readonly detail: string | null;
  readonly disabled: boolean;
  readonly lastSeenAt: string | null;
  /** Held on the whole organisation; null when they have roles on some workspaces only. */
  readonly role: OrganizationRole | null;
  readonly workspaces: readonly { readonly workspaceId: string; readonly name: string; readonly role: WorkspaceRole }[];
}
export interface MemberRef {
  readonly kind: PrincipalKind;
  readonly principalId: string;
  readonly organizationId: string;
}
/** What differs: an absent field stays as it is, and a null role takes that role away. */
export interface MemberChange {
  readonly role?: OrganizationRole | null;
  readonly workspaces?: readonly { readonly workspaceId: string; readonly role: WorkspaceRole | null }[];
}
export interface TokenRow {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly ownerId: string;
  readonly ownerName: string | null;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
  readonly permissions: readonly TokenPermission[];
  /** Decision 082: made by browser sign-in rather than as a personal token. */
  readonly connection: boolean;
}
/** Decision 082: what a client registered. The name is the client's own claim. */
export interface OAuthClient {
  readonly id: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
}
/** The secrets of a connection, as digests: the access token now, the refresh family and its current token. */
export interface ConnectionSecrets {
  readonly accessDigest: string;
  readonly accessExpiresAt: string;
  readonly refreshDigest: string;
}
export interface NewConnection extends ConnectionSecrets {
  readonly id: string;
  readonly userId: string;
  /** Stored with the connection if it is not yet; its id is the storage id. */
  readonly client: OAuthClient;
  readonly name: string;
  readonly familyDigest: string;
  readonly expiresAt: string;
  readonly permissions: readonly TokenPermission[];
}
export interface Refresh {
  readonly clientId: string;
  readonly familyDigest: string;
  readonly refreshDigest: string;
  readonly next: ConnectionSecrets;
}
export interface NewToken {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly prefix: string;
  readonly digest: string;
  readonly expiresAt: string;
  readonly permissions: readonly TokenPermission[];
}
/** Exact matches; null leaves that field unfiltered. */
export interface AuditFilter {
  readonly actorId: string | null;
  readonly action: string | null;
  readonly workspaceId: string | null;
}
export interface AuditRow {
  readonly seq: number;
  readonly at: string;
  readonly actorKind: PrincipalKind | 'system';
  readonly actorId: string | null;
  readonly actorName: string | null;
  readonly via: AccessVia;
  readonly action: string;
  readonly targetKind: string | null;
  readonly targetId: string | null;
  readonly workspaceId: string | null;
  readonly detail: string | null;
  /** Current names, null when the entity is gone. */
  readonly targetName: string | null;
  readonly workspaceName: string | null;
  readonly tokenId: string | null;
  readonly tokenName: string | null;
}
export interface Identity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly name: string | null;
}
export interface OwnerClaim {
  readonly issuer: string;
  readonly email: string;
}
export type Refused = { readonly refused: AccessRefusal };
export type SignInResult =
  { readonly userId: string } | { readonly refused: 'disabled' | 'not_owner' | 'email_unverified' };
export interface MachineClaims {
  readonly issuer: string;
  readonly subject: string;
  readonly clientId: string | null;
  readonly displayName: string | null;
}
export interface NewSession {
  readonly digest: string;
  readonly csrfToken: string;
  readonly expiresAt: string;
}

/** Each call is one transaction in the metadata store; roles are read afresh on every call. */
export interface AuditPrune {
  readonly removed: number;
  /** Whether older entries may be left for another batch. */
  readonly more: boolean;
  readonly keptDays: number;
}
export interface AccessStore {
  authSession(digest: string, now: string): Promise<PrincipalRecord | null>;
  authToken(digest: string, now: string): Promise<PrincipalRecord | null>;
  authMachine(claims: MachineClaims, now: string): Promise<PrincipalRecord | null>;
  signIn(identity: Identity, claim: OwnerClaim, session: NewSession, now: string): Promise<SignInResult>;
  logout(digest: string): Promise<void>;
  ensureLocalOwner(now: string): Promise<PrincipalRecord>;
  /** Decisions 079 and 081: takes all but Read and Run tests from the loopback Owner's tokens once sign-in is a provider's. */
  dropLocalManage(now: string): Promise<void>;
  principal(kind: PrincipalKind, id: string): Promise<PrincipalRecord | null>;
  listUsers(): Promise<{ items: UserRow[]; truncated: boolean }>;
  patchUser(
    actor: Actor,
    userId: string,
    change: { role?: 'admin' | 'none'; disabled?: boolean },
    now: string,
  ): Promise<UserRow | Refused>;
  transferOwnership(actor: Actor, userId: string, now: string): Promise<{ done: true } | Refused>;
  ownerClaimed(): Promise<{ ownerClaimed: boolean }>;
  listServiceAccounts(): Promise<{ items: ServiceAccountRow[]; truncated: boolean }>;
  createServiceAccount(
    actor: Actor,
    input: { name: string; description: string; subject?: string; clientId?: string },
    id: string,
    now: string,
  ): Promise<ServiceAccountRow | Refused>;
  patchServiceAccount(
    actor: Actor,
    id: string,
    change: {
      name?: string;
      description?: string;
      disabled?: boolean;
      protectedEnvironmentIds?: string[];
      /** The list the change was made from; required with a new one, and `conflict` when it is no longer that. */
      expectedProtectedEnvironmentIds?: string[];
    },
    now: string,
  ): Promise<ServiceAccountRow | Refused>;
  deleteServiceAccount(actor: Actor, id: string, now: string): Promise<{ done: true } | Refused>;
  listSeenMachines(): Promise<SeenMachineRow[]>;
  listWorkspaceAccess(workspaceId: string): Promise<WorkspaceAccessRow[]>;
  putGrant(
    actor: Actor,
    grant: { kind: PrincipalKind; principalId: string; workspaceId: string; role: WorkspaceRole },
    now: string,
  ): Promise<WorkspaceAccessRow | Refused>;
  deleteGrant(
    actor: Actor,
    grant: { kind: PrincipalKind; principalId: string; workspaceId: string },
    now: string,
  ): Promise<{ done: true } | Refused>;
  listMembers(organizationId: string): Promise<{ items: MemberRow[]; truncated: boolean }>;
  /** The one person who signed in with this email and has no role here yet; `not_found` for anyone else. */
  addMember(
    actor: Actor,
    organizationId: string,
    email: string,
    change: MemberChange,
    now: string,
  ): Promise<MemberRow | Refused>;
  changeMember(actor: Actor, member: MemberRef, change: MemberChange, now: string): Promise<MemberRow | Refused>;
  removeMember(actor: Actor, member: MemberRef, now: string): Promise<{ done: true } | Refused>;
  listTokens(userId: string | null): Promise<TokenRow[]>;
  createToken(actor: Actor, token: NewToken, now: string): Promise<TokenRow | Refused>;
  revokeToken(actor: Actor, tokenId: string, onlyUserId: string | null, now: string): Promise<{ done: true } | Refused>;
  /** Decision 082: a client that a person has connected, else null. */
  getClient(id: string): Promise<OAuthClient | null>;
  /** Replaces the user's earlier connection of the same client. Refused `conflict` when a limit is reached. */
  createConnection(actor: Actor, connection: NewConnection, now: string): Promise<{ done: true } | Refused>;
  /** A refresh token used a second time revokes the connection. */
  refreshConnection(refresh: Refresh, now: string): Promise<{ expiresAt: string } | Refused>;
  recordAudit(
    actor: Actor,
    entry: {
      action: string;
      targetKind: string | null;
      targetId: string | null;
      workspaceId: string | null;
      detail: string | null;
    },
    now: string,
  ): Promise<void>;
  /** Decision 101: one bounded batch of the entries older than the installation keeps them. */
  pruneAudit(now: string): Promise<AuditPrune>;
  listAudit(before: number | null, limit: number, filter: AuditFilter): Promise<AuditRow[]>;
}
