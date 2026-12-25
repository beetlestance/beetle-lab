/** Decisions 077 and 100: who may do what. Pure rules over a principal the store resolved on this request. */
export type InstallationRole = 'owner' | 'admin' | 'none';
/** Lowest first; each role may do what the ones before it may. */
export const ROLES = ['viewer', 'executor', 'editor', 'admin'] as const;
/** A role on an organisation: it holds in every workspace of it, later ones too. */
export type OrganizationRole = (typeof ROLES)[number];
/** A role on one workspace. Admin is held on an organisation only. */
export type WorkspaceRole = Exclude<OrganizationRole, 'admin'>;
export type PrincipalKind = 'user' | 'service_account';
/** `local`: the loopback profile's implicit owner. `token`, `idp_token`: a bearer, which reaches the automation surface only. */
export type AccessVia = 'local' | 'session' | 'token' | 'idp_token';
/** Decision 081: what a bearer may ask for, on top of which its owner's role still decides. */
export type TokenPermission = 'read' | 'run' | 'edit' | 'settings' | 'agents';
/** A provider token is not made in Lab, so it has decision 059's reads and runs. */
export const PROVIDER_PERMISSIONS: readonly TokenPermission[] = ['read', 'run'];
/** Past these a permission changes the installation: only a signed-in session can give it once sign-in is used. */
export const PLAIN_PERMISSIONS: readonly TokenPermission[] = ['read', 'run'];

/** The role in effect in one workspace: the higher of the organisation's and the workspace's own. */
export interface GrantRecord {
  readonly workspaceId: string;
  readonly organizationId: string;
  readonly role: OrganizationRole;
}
export interface OrganizationGrant {
  readonly organizationId: string;
  readonly role: OrganizationRole;
}
/** What the store knows of the caller at one instant; never cached across requests. */
export interface PrincipalRecord {
  readonly kind: PrincipalKind;
  readonly id: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly installationRole: InstallationRole;
  /** Empty for the Owner and an installation Admin, who need none. */
  readonly organizations: readonly OrganizationGrant[];
  readonly grants: readonly GrantRecord[];
  /** Only for a session: the CSRF token and expiry stored with it. */
  readonly session?: { readonly csrfToken: string; readonly expiresAt: string };
  readonly tokenId?: string;
  /** Decision 081: every bearer's permissions, whatever issued it; a session or the loopback browser has none. */
  readonly permissions?: readonly TokenPermission[];
  /** Decision 082: a browser sign-in connection, whose access token is meant for the MCP server alone. */
  readonly connection?: boolean;
}
export interface Principal extends PrincipalRecord {
  readonly via: AccessVia;
}
/** What a refusal in the store means for the caller. */
export type AccessRefusal = 'not_found' | 'forbidden' | 'conflict' | 'invalid';

export function isAdmin(principal: Principal): boolean {
  return principal.installationRole === 'owner' || principal.installationRole === 'admin';
}
export function isOwner(principal: Principal): boolean {
  return principal.installationRole === 'owner';
}
const rank = (role: OrganizationRole): number => ROLES.indexOf(role);
export function atLeast(role: OrganizationRole | undefined, least: OrganizationRole): boolean {
  return role !== undefined && rank(role) >= rank(least);
}
export function higher(left: OrganizationRole, right: OrganizationRole): OrganizationRole {
  return rank(left) >= rank(right) ? left : right;
}
/** The role in effect in the workspace: `admin` for the Owner and an installation Admin, else what was granted. */
export function roleIn(principal: Principal, workspaceId: string): OrganizationRole | undefined {
  if (isAdmin(principal)) return 'admin';
  const id = workspaceId.toLowerCase();
  return principal.grants.find((candidate) => candidate.workspaceId === id)?.role;
}
/** The role held on the organisation itself; a role in only some of its workspaces is none. */
export function organizationRole(principal: Principal, organizationId: string): OrganizationRole | undefined {
  if (isAdmin(principal)) return 'admin';
  const id = organizationId.toLowerCase();
  return principal.organizations.find((candidate) => candidate.organizationId === id)?.role;
}
export type WorkspaceNeed = 'read' | 'run' | 'write' | 'admin';
const LEAST: Readonly<Record<WorkspaceNeed, OrganizationRole>> = {
  read: 'viewer',
  run: 'executor',
  write: 'editor',
  admin: 'admin',
};
/** Viewer reads, Executor also runs, Editor also writes, and the organisation's Admin also manages. */
export function allows(role: OrganizationRole | undefined, need: WorkspaceNeed): boolean {
  return atLeast(role, LEAST[need]);
}
/** Whether the principal holds at least this role anywhere. */
export function holdsAnywhere(principal: Principal, least: OrganizationRole): boolean {
  return (
    isAdmin(principal) || [...principal.organizations, ...principal.grants].some((grant) => atLeast(grant.role, least))
  );
}
/** Whether any part of the organization is visible to the principal. */
export function seesOrganization(principal: Principal, organizationId: string): boolean {
  if (organizationRole(principal, organizationId) !== undefined) return true;
  const id = organizationId.toLowerCase();
  return principal.grants.some((grant) => grant.organizationId === id);
}
/** Whether a bearer (a personal token or a provider token) may be used for the operation. */
export function bearerOnly(via: AccessVia): boolean {
  return via === 'token' || via === 'idp_token';
}
