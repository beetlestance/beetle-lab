import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { SettingsReader } from '../../../../ports/settings-reader.js';
import type { Principal } from '../../../../domain/access/index.js';
import type { SettingsActor, SettingsStore } from '../../../../ports/settings.js';
import type { IntentDigest } from '../../../../application/namespaces/index.js';
import { getSettings } from '../../../../application/settings/index.js';
import { registerApiOperation } from '../api-route.js';
import { patchRecorded } from './audit-detail.js';

export interface SettingsRouteOptions {
  readonly reader: SettingsReader;
  readonly store: SettingsStore;
  readonly digest: IntentDigest;
  /** Required composition-owned session/origin/CSRF guard before body parsing. */
  readonly authorize: onRequestAsyncHookHandler;
}

/** Who a change is recorded against; absent without a signed-in caller. */
function actorOf(principal: Principal | undefined): SettingsActor | undefined {
  if (!principal) return undefined;
  const { kind, id, via, tokenId } = principal;
  const name = principal.name ?? principal.email;
  return { kind, id, name, via, ...(tokenId === undefined ? {} : { tokenId }) };
}

/** Encapsulated shipped operations; configure API errors/schema compilers first. */
export function registerSettingsRoutes(server: FastifyInstance, options: SettingsRouteOptions): void {
  if (typeof options.authorize !== 'function') throw new Error('Settings authorization guard required');
  const dependencies = Object.freeze({ ...options });
  const by = (principal: Principal | undefined) => ({ ...dependencies, actor: actorOf(principal) });
  server.register(async (scoped) => {
    scoped.addHook('onRequest', dependencies.authorize);
    registerApiOperation(scoped, 'getInstallationSettings', () =>
      getSettings({ kind: 'installation' }, dependencies.reader),
    );
    registerApiOperation(scoped, 'patchInstallationSettings', ({ body, note, principal }) =>
      patchRecorded(note, by(principal), { kind: 'installation' }, body),
    );
    registerApiOperation(scoped, 'getOrganizationSettings', ({ params }) =>
      getSettings({ kind: 'organization', organizationId: params.organizationId }, dependencies.reader),
    );
    registerApiOperation(scoped, 'patchOrganizationSettings', ({ params, body, note, principal }) =>
      patchRecorded(note, by(principal), { kind: 'organization', organizationId: params.organizationId }, body),
    );
    registerApiOperation(scoped, 'getWorkspaceSettings', ({ params }) =>
      getSettings(
        { kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId },
        dependencies.reader,
      ),
    );
    registerApiOperation(scoped, 'patchWorkspaceSettings', ({ params, body, note, principal }) =>
      patchRecorded(
        note,
        by(principal),
        { kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId },
        body,
      ),
    );
  });
}
