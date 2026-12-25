import type { InstallationRole, OrganizationRole } from '@beetle/contracts/api';

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A time in the person's own locale and zone; `never` when the event has not happened. */
export function when(value: string | null | undefined, never = 'Never'): string {
  return value ? stamp.format(new Date(value)) : never;
}

export const installationRoleLabel: Record<InstallationRole, string> = { owner: 'Owner', admin: 'Admin', none: 'None' };

export const roleLabel: Record<OrganizationRole, string> = {
  viewer: 'Viewer',
  executor: 'Executor',
  editor: 'Editor',
  admin: 'Admin',
};
/** Said after "is now": "an Executor". */
export const aRole = (role: OrganizationRole): string => `${role === 'viewer' ? 'a' : 'an'} ${roleLabel[role]}`;
export const roleHelp: Record<OrganizationRole, string> = {
  viewer: 'Reads suites, inputs, runs and results.',
  executor: 'Viewer, and starts, cancels, repeats and exports runs.',
  editor: 'Executor, and changes suites, inputs, folders, notes and pins.',
  admin:
    'Editor, and deletes runs and manages the organization’s members, workspaces, environments, secrets and settings.',
};
/** What one workspace can give; Admin is held on the organization. */
export const workspaceRoles = ['viewer', 'executor', 'editor'] as const;
export const organizationRoles = [...workspaceRoles, 'admin'] as const;

export const workspaceRoleHelp = workspaceRoles.map((role) => `${roleLabel[role]}: ${roleHelp[role]}`).join(' ');

/** The person's name for a table cell; the email or a plain fallback when the provider gave none. */
export function personName(name: string | null, email: string | null): string {
  return name ?? email ?? 'Unnamed';
}
