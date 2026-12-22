import type { AccessRole, InstallationRole } from '@beetle/contracts/api';

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** A time in the person's own locale and zone; `never` when the event has not happened. */
export function when(value: string | null | undefined, never = 'Never'): string {
  return value ? stamp.format(new Date(value)) : never;
}

export const installationRoleLabel: Record<InstallationRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  none: 'Workspace roles only',
};

export const workspaceRoleLabel: Record<AccessRole, string> = { member: 'Member', viewer: 'Viewer' };

export const workspaceRoleHelp =
  'Member: create and edit suites and inputs, start and cancel runs, pin, add notes and export. Viewer: read only.';

/** The person's name for a table cell; the email or a plain fallback when the provider gave none. */
export function personName(name: string | null, email: string | null): string {
  return name ?? email ?? 'Unnamed';
}
