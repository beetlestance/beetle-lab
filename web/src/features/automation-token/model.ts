import type { AutomationTokenStatus } from '@beetle/contracts/api';

const created = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export const tokenIntro =
  'Scripts, CI and AI agents call the API with this token instead of a browser session. It can start, cancel, compare and export runs and read everything else. It cannot change settings, suites or inputs, or manage itself.';

/** One line on whether a token exists; the token itself is never readable again. */
export function statusText(status: AutomationTokenStatus): string {
  if (!status.configured || !status.createdAt)
    return 'No token. Automation can only reach this installation once you create one.';
  return `A token exists, created ${created.format(new Date(status.createdAt))} UTC.`;
}

/** The exact line a header file holds: `curl -H @file` sends it as it is. */
export function headerLine(token: string): string {
  return `Authorization: Bearer ${token}`;
}

/** A curl call reading the header file; the token stays out of the command and the shell history. */
export function curlExample(origin: string): string {
  return `curl -H @"$HOME/.beetle-lab-token" ${origin}/api/v2/organizations?limit=100`;
}
