import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import {
  engineCatalogue,
  getInstallationStatus,
  getRunQueue,
  getUpgradeStatus,
  installationCapacity,
} from '../../../../application/installation-status/index.js';
import type { UpgradeControls, UpgradeFacts } from '../../../../application/installation-status/index.js';
import type { AgentStatusView, InstallationStatusReader } from '../../../../ports/installation-status.js';
import { registerApiOperation } from '../api-route.js';
import { registerCapacityRoute } from './capacity.js';
import type { FixedWindow } from './capacity.js';
import type { StorageCheck } from '@beetle/contracts/api';

export interface InstallationStatusRouteOptions {
  readonly reader: InstallationStatusReader;
  /** Null when no agent runtime is configured; never triggers agent I/O. */
  readonly agent: () => AgentStatusView | null;
  readonly authorize: onRequestAsyncHookHandler;
  readonly nowMs: () => number;
  readonly upgrade: UpgradeFacts;
  readonly gate: UpgradeControls;
  /** Tests may supply a window; production uses the decision 047 default. */
  readonly capacityWindow?: FixedWindow;
  /** Decision 059: the owner's storage check (`storage-check.ts`); unmeasured when absent. */
  readonly storageCheck?: () => Promise<StorageCheck>;
}

/**
 * Installation status, run queue reads and the upgrade controls behind the composition-owned
 * session guard. Each upgrade control replies with the status it leaves behind. The capacity
 * projection of the same status read is the one route here without the guard.
 */
export function registerInstallationStatusRoutes(
  server: FastifyInstance,
  options: InstallationStatusRouteOptions,
): void {
  if (typeof options.authorize !== 'function') throw Error('Installation status authorization required');
  const dependencies = Object.freeze({ ...options });
  const status = () =>
    getInstallationStatus({ reader: dependencies.reader, agent: dependencies.agent(), nowMs: dependencies.nowMs() });
  registerCapacityRoute(
    server,
    async () => {
      const phase = dependencies.gate.phase();
      return installationCapacity(await status(), phase === 'fenced' || phase === 'draining');
    },
    dependencies.capacityWindow,
  );
  server.register(async (scoped) => {
    scoped.addHook('onRequest', dependencies.authorize);
    registerApiOperation(scoped, 'getInstallationStatus', status);
    registerApiOperation(scoped, 'listEngines', async () => engineCatalogue(await status()));
    const upgradeStatus = () =>
      getUpgradeStatus({
        reader: dependencies.reader,
        agent: dependencies.agent(),
        facts: dependencies.upgrade,
        gate: dependencies.gate,
        nowMs: dependencies.nowMs(),
      });
    registerApiOperation(scoped, 'getUpgradeStatus', upgradeStatus);
    registerApiOperation(scoped, 'startUpgradeDrain', async () => {
      await dependencies.gate.startDrain();
      return upgradeStatus();
    });
    registerApiOperation(scoped, 'cancelUpgradeDrain', async () => {
      await dependencies.gate.cancelDrain();
      return upgradeStatus();
    });
    registerApiOperation(scoped, 'activateUpgrade', async ({ body }) => {
      await dependencies.gate.activate(body.operationId);
      return upgradeStatus();
    });
    registerApiOperation(
      scoped,
      'checkInstallationStorage',
      dependencies.storageCheck ?? (async () => ({ status: 'storage_unmeasured' as const })),
    );
    registerApiOperation(scoped, 'getRunQueue', ({ params }) =>
      getRunQueue(
        {
          scope: { kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId },
          id: params.runId,
        },
        dependencies.reader,
        dependencies.nowMs(),
      ),
    );
  });
}
