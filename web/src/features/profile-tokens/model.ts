import type { AccessToken } from '@beetle/contracts/api';

export const tokenIntro =
  'Scripts, CI and AI agents call the API with a token instead of a browser session. Each token belongs to you and can only do what your own roles allow, limited to reading and to starting, cancelling, comparing and exporting runs. It cannot change settings, suites or inputs, or manage access. Create one per script so you can revoke it alone.';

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
