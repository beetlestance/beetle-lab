import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { registerEnvironmentRoutes } from '../adapters/inbound/http/environments/index.js';
import { registerNamespaceRoutes } from '../adapters/inbound/http/namespaces/index.js';
import { registerOverviewRoute } from '../adapters/inbound/http/overview/index.js';
import { registerSecretRoutes } from '../adapters/inbound/http/secrets/index.js';
import type { SecretVault } from '../ports/secret-vault.js';
import { registerRunRoutes } from '../adapters/inbound/http/runs/index.js';
import { registerSettingsRoutes } from '../adapters/inbound/http/settings/index.js';
import { registerSuiteRoutes } from '../adapters/inbound/http/suites/index.js';
import type { Metadata } from '../adapters/outbound/sqlite/index.js';
import type { SetAsideClearanceSignal } from '../ports/runs.js';
import { metadataErrorOptions } from './metadata-errors.js';

const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** Namespace, suite, environment, overview, run and settings routes over one metadata store and session guard. */
export function registerAuthoring(
  server: FastifyInstance,
  store: Metadata,
  authorize: onRequestAsyncHookHandler,
  vault: SecretVault,
  setAsideClearances?: Pick<SetAsideClearanceSignal, 'notify'>,
): void {
  registerNamespaceRoutes(server, {
    deletions: store.namespaceDeletions,
    store: store.namespaces,
    reader: store,
    newId: randomUUID,
    digest,
    authorize: authorize,
  });
  registerSuiteRoutes(server, {
    store: store.suites,
    reader: store.suites,
    newId: randomUUID,
    digest,
    now: () => new Date().toISOString(),
    authorize: authorize,
  });
  registerEnvironmentRoutes(server, { store: store.environments, newId: randomUUID, authorize });
  registerSecretRoutes(server, { store: store.secrets, vault, newId: randomUUID, authorize });
  registerOverviewRoute(server, {
    reader: store.overview,
    organizationReader: store.organizationOverview,
    authorize: authorize,
    now: () => new Date().toISOString(),
  });
  registerRunRoutes(server, {
    store: store.runs,
    reader: store.runs,
    resultReader: store.results,
    eventReader: store.runEvents,
    classify: metadataErrorOptions.classify,
    newId: randomUUID,
    digest,
    now: () => new Date().toISOString(),
    authorize: authorize,
    ...(setAsideClearances ? { onSetAsideCleared: setAsideClearances.notify } : {}),
  });
  registerSettingsRoutes(server, { store: store.settings, reader: store, digest, authorize });
}
