import type { FastifyInstance } from 'fastify';
import { apiOperations } from '@beetle/contracts/api';
import { ApiFault } from '../adapters/inbound/http/api-errors.js';
import { apiRoutePath } from '../adapters/inbound/http/api-route.js';
import { MCP_PATH } from '../adapters/inbound/mcp/index.js';
import { METADATA_SCHEMA_VERSION } from '../adapters/outbound/sqlite/schema.js';
// The bundler inlines this field at build time, so the image reports the version it was built from.
import { version as bundledVersion } from '../../package.json';
// The release floor (decision 043) lives in the root package.json, beside the installer's copy of it.
import { beetle } from '../../../package.json';

/**
 * Offline upgrade fence. The installer sets `upgradeFence` (the upgrade operation UUID)
 * in the ready configuration selector together with the new pins and clears it only on
 * explicit activation. While it is set, or while an app drain is open, the serving backend
 * accepts reads, browser-session exchanges, cancellation, previews, the storage check and the upgrade controls,
 * and refuses every other mutation before body parsing with the retryable 503 `upgrade_pending`.
 * An app drain alone also admits `deleteInput`, so the administrator can discard an upload still
 * staging; its handler refuses any other input with the same code (`inputs/json.ts`).
 */
export function upgradeFenced(receipt: unknown): string | null {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return null;
  if (!Object.hasOwn(receipt, 'upgradeFence')) return null;
  const fence = (receipt as Record<string, unknown>).upgradeFence;
  if (typeof fence !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(fence))
    throw new TypeError('Invalid upgrade fence');
  return fence;
}
/** Release names are optional build metadata; an absent or invalid name is reported as unknown, never guessed. */
export function releaseName(value: string | undefined): string | null {
  return value && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/u.test(value) ? value : null;
}
/** `BEETLE_RELEASE` when it is a valid name, otherwise the backend package version baked in at build time. */
export function installedRelease(override: string | undefined, bundled: string = bundledVersion): string | null {
  return releaseName(override) ?? releaseName(bundled);
}
/**
 * What the upgrade status reports about this process: its release, the oldest release it upgrades
 * from in one step (`beetle.upgradesFrom`, the floor the bundled installer enforces) and its metadata schema.
 */
export function upgradeFacts(options: { readonly release?: string }, floor: string | undefined = beetle.upgradesFrom) {
  return { release: options.release ?? null, floor: releaseName(floor), metadataSchema: METADATA_SCHEMA_VERSION };
}
const permitted = new Set([
  'openLocalBrowserSession',
  'pairBrowserSession',
  'logoutBrowserSession',
  'cancelRun',
  'cancelExport',
  'compareRuns',
  'previewInstallationRetention',
  'previewOrganizationRetention',
  'previewWorkspaceRetention',
  'previewRunDeletion',
  'startUpgradeDrain',
  'cancelUpgradeDrain',
  'activateUpgrade',
  // Decision 059: the storage check writes nothing to metadata, only a removed probe directory.
  'checkInstallationStorage',
]);
/**
 * The routes of the named API operations, keyed as Fastify registers them (`:param`), because
 * admission hooks match `routeOptions.url`. The storage stall refusal (`storage-admission.ts`) uses it too.
 */
export function operationRoutes(names: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(
    apiOperations
      .filter((operation) => names.has(operation.name))
      .map((operation) => `${operation.method} ${apiRoutePath(operation.path)}`),
  );
}
export const upgradeFenceExchanges: ReadonlySet<string> = operationRoutes(permitted);
const drainOnly = new Set(['deleteInput']);
/**
 * Admitted under an app drain but not the host fence: the handler narrows each to the work that
 * lets the drain finish. Under the fence the services restart and startup recovery owns uploads.
 */
export const upgradeDrainExchanges: ReadonlySet<string> = operationRoutes(drainOnly);
/** `closed` and `draining` are read per request: an app drain or activation changes them while serving. */
export function protectUpgrade(
  server: FastifyInstance,
  closed: () => boolean = () => true,
  draining: () => boolean = () => false,
): void {
  server.addHook('onRequest', async (request) => {
    if (request.method === 'GET' || request.method === 'HEAD' || !closed()) return;
    const route = `${request.method} ${request.routeOptions.url}`;
    // Decision 080: an MCP request changes nothing itself; each API call it makes is gated here.
    if (route === `POST ${MCP_PATH}`) return;
    if (upgradeFenceExchanges.has(route) || (draining() && upgradeDrainExchanges.has(route))) return;
    throw new ApiFault('upgrade_pending');
  });
}
