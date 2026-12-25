import type { AccessRole, OrganizationMember, OrganizationRole } from '@beetle/contracts/api';
import { queryKeys } from '../../app/queries.js';
import { roleLabel } from '../access/format.js';

/** What the role picker offers: a role on the whole organization, or none and roles on chosen workspaces. */
export type Choice = OrganizationRole | 'chosen';
/** The role picked for each workspace; '' is none of its own. */
export type Picks = Readonly<Record<string, AccessRole | ''>>;

/** The dialog open over the list. */
export type Open =
  | { kind: 'add' }
  | { kind: 'remove'; member: OrganizationMember }
  /** `chosenOnly`: the role picker chose "Chosen workspaces", so saving takes the organization's role away. */
  | { kind: 'workspaces'; member: OrganizationMember; chosenOnly: boolean };

/** The most workspaces one change may name (contracts PatchOrganizationMemberRequest). */
export const CHANGED_AT_ONCE = 100;

export const memberName = (member: OrganizationMember): string => member.name ?? member.detail ?? 'Unnamed';

/** Everything that shows this organization's roles, or a count of them. */
export const membersChanged = (organizationId: string) =>
  [queryKeys.organization(organizationId), queryKeys.accessUsers, queryKeys.serviceAccounts] as const;

/** "All, and Editor in checkout" or "checkout: Viewer, payments: Editor and 2 more". */
export function workspacesText({ role, workspaces }: OrganizationMember): string {
  if (role === 'admin') return 'All';
  const shown = workspaces.slice(0, 2).map((entry) => `${entry.name}: ${roleLabel[entry.role]}`);
  const more = workspaces.length > 2 ? ` and ${workspaces.length - 2} more` : '';
  const single = shown.join(', ') + more;
  if (role === null) return single || 'None';
  return single ? `All, and ${single}` : 'All';
}

/** Only what differs from what they hold, so a workspace not on screen keeps its role. */
export function changedPicks(held: Picks, picks: Picks): { workspaceId: string; role: AccessRole | null }[] {
  return Object.entries(picks)
    .filter(([workspaceId, role]) => role !== (held[workspaceId] ?? ''))
    .map(([workspaceId, role]) => ({ workspaceId, role: role || null }));
}
