/** Decision 077: who may do what. Pure rules over a principal the store resolved on this request. */
export type InstallationRole = 'owner' | 'admin' | 'none';
export type WorkspaceRole = 'member' | 'viewer';
export type PrincipalKind = 'user' | 'service_account';
/** `local`: the loopback profile's implicit owner. `token`, `idp_token`: a bearer, which reaches the automation surface only. */
export type AccessVia = 'local' | 'session' | 'token' | 'idp_token';
export type DefaultRole = 'none' | 'viewer';
/** Decision 081: what a bearer may ask for, on top of which its owner's role still decides. */
export type TokenPermission = 'read' | 'run' | 'edit' | 'settings' | 'agents';
/** A provider token is not made in Lab, so it has decision 059's reads and runs. */
export const PROVIDER_PERMISSIONS: readonly TokenPermission[] = ['read', 'run'];
/** Past these a permission changes the installation: only a signed-in session can give it once sign-in is used. */
export const PLAIN_PERMISSIONS: readonly TokenPermission[] = ['read', 'run'];

export interface GrantRecord {
  readonly workspaceId: string;
  readonly organizationId: string;
  readonly role: WorkspaceRole;
}
/** What the store knows of the caller at one instant; never cached across requests. */
export interface PrincipalRecord {
  readonly kind: PrincipalKind;
  readonly id: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly installationRole: InstallationRole;
  readonly defaultRole: DefaultRole;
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
/** Whether the principal reads every workspace: Owner, Admin, or a user under the Viewer-everywhere default. */
export function readsAll(principal: Principal): boolean {
  return isAdmin(principal) || (principal.kind === 'user' && principal.defaultRole === 'viewer');
}
/** The workspace role in effect: `admin` for Owner and Admin, else the grant, else the default role. */
export function roleIn(principal: Principal, workspaceId: string): WorkspaceRole | 'admin' | undefined {
  if (isAdmin(principal)) return 'admin';
  const id = workspaceId.toLowerCase();
  const grant = principal.grants.find((candidate) => candidate.workspaceId === id);
  if (grant) return grant.role;
  return principal.kind === 'user' && principal.defaultRole === 'viewer' ? 'viewer' : undefined;
}
export type WorkspaceNeed = 'read' | 'write';
/** Viewer reads; Member and the installation roles also write. */
export function allows(role: WorkspaceRole | 'admin' | undefined, need: WorkspaceNeed): boolean {
  if (role === undefined) return false;
  return need === 'read' || role === 'member' || role === 'admin';
}
/** Whether the principal can see at least one workspace. */
export function seesAnyWorkspace(principal: Principal): boolean {
  return readsAll(principal) || principal.grants.length > 0;
}
/** Whether any workspace of the organization is visible to the principal. */
export function seesOrganization(principal: Principal, organizationId: string): boolean {
  if (readsAll(principal)) return true;
  const id = organizationId.toLowerCase();
  return principal.grants.some((grant) => grant.organizationId === id);
}
/** Whether a bearer (a personal token or a provider token) may be used for the operation. */
export function bearerOnly(via: AccessVia): boolean {
  return via === 'token' || via === 'idp_token';
}
