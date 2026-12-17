import {
  apiOperations,
  EXPORT_CONTENT_ROUTE,
  INPUT_CONTENT_ROUTE,
  RUN_ARTIFACT_CONTENT_ROUTE,
  RUN_EVENT_STREAM_ROUTE,
} from '@beetle/contracts/api';
import { apiRoutePath } from '../api-route.js';

/**
 * Decision 059: the only writes an automation token may make: start, cancel, compare and export.
 * Every other write (namespaces, suites, inputs, settings, retention, pins, notes, retry, the
 * upgrade and capacity controls, the storage check, sessions and the token itself) needs the
 * owner's browser session.
 */
export const AUTOMATION_TOKEN_WRITES: readonly string[] = [
  'createRun',
  'cancelRun',
  'compareRuns',
  'createExport',
  'createRunExport',
];
/** Reads that describe the owner's own credentials stay session-only. */
export const SESSION_ONLY_READS: readonly string[] = ['getBrowserSession', 'getAutomationToken'];
/** Byte routes outside the JSON catalogue that a token may read. */
const BYTE_READS = [RUN_ARTIFACT_CONTENT_ROUTE, EXPORT_CONTENT_ROUTE, INPUT_CONTENT_ROUTE, RUN_EVENT_STREAM_ROUTE];

const allowed: ReadonlySet<string> = new Set([
  ...apiOperations
    .filter(
      (operation) =>
        (operation.method === 'GET' && !SESSION_ONLY_READS.includes(operation.name)) ||
        AUTOMATION_TOKEN_WRITES.includes(operation.name),
    )
    .map((operation) => `${operation.method} ${apiRoutePath(operation.path)}`),
  ...BYTE_READS.map((route) => `GET ${route}`),
]);

/** An explicit allow-list: a route not named here, including any added later, refuses the token. */
export function automationRoute(method: string, route: string | undefined): boolean {
  return route !== undefined && allowed.has(`${method === 'HEAD' ? 'GET' : method} ${route}`);
}
