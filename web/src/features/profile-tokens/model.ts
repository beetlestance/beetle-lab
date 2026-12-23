import { TOKEN_PERMISSION_LABELS } from '@beetle/contracts/api';
import type { AccessToken, TokenPermission } from '@beetle/contracts/api';

export const tokenIntro =
  'Scripts, CI and AI agents call the API with a token instead of a browser session. Each token belongs to you and can only do what you tick, and only as far as your own roles allow. No token can manage people, access or tokens, or delete organisations, workspaces or runs. Create one per script so you can revoke it alone. Programs you connected by signing in through the browser are listed here too.';

export const permissionGroups: readonly { title: string; permissions: readonly TokenPermission[] }[] = [
  { title: 'Tests', permissions: ['read', 'run', 'edit'] },
  { title: 'Administration', permissions: ['settings', 'agents'] },
];
export const permissionHints: Readonly<Record<TokenPermission, string>> = {
  read: 'See workspaces, suites, runs and results.',
  run: 'Start and cancel runs, and export scripts. Runs send real traffic.',
  edit: 'Create and change workspaces, suites, revisions and inputs, and which agents they require.',
  settings: 'Change settings, including capacity and retention.',
  agents: 'List, add, change and revoke agents. Adding one returns its secret join token.',
};
export const defaultPermissions: readonly TokenPermission[] = ['read', 'run'];
/** Read is on every token, so only the rest is worth a place in a list. */
export function permissionSummary(permissions: readonly TokenPermission[]): string {
  const more = permissions.filter((permission) => permission !== 'read');
  return more.length ? more.map((permission) => TOKEN_PERMISSION_LABELS[permission]).join(', ') : 'Read only';
}

export const defaultExpiryDays = 90;
export const maxExpiryDays = 365;

export type TokenStatus = 'Active' | 'Expired' | 'Revoked';

/** Revoked wins over expired: a revoked token is gone for good whatever its date says. */
export function tokenStatus(token: AccessToken, now = Date.now()): TokenStatus {
  if (token.revokedAt) return 'Revoked';
  return token.expiresAt && Date.parse(token.expiresAt) <= now ? 'Expired' : 'Active';
}

/** The exact line a header file holds: `curl -H @file` sends it as it is. */
export function headerLine(token: string): string {
  return `Authorization: Bearer ${token}`;
}

/** A curl call reading the header file; the token stays out of the command and the shell history. */
export function curlExample(origin: string): string {
  return `curl -H @"$HOME/.beetle-lab-token" ${origin}/api/v2/organizations?limit=100`;
}

/** A whole number of days within what the service accepts, or null. */
export function parseDays(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const days = Number(text);
  return days >= 1 && days <= maxExpiryDays ? days : null;
}
