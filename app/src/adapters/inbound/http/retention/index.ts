import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { cleanupDriverState } from './driver-state.js';
import type { RetentionDriverState, WorkspaceScope } from '@beetle/contracts/api';
import type { RetentionMetadata } from '../../../../ports/retention.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import { retentionPreview, retentionTraversal } from '../../../../application/retention/index.js';
import { registerApiOperation } from '../api-route.js';
import { ApiFault } from '../api-errors.js';
import { allows, roleIn } from '../../../../domain/access/index.js';
import type { Principal } from '../../../../domain/access/index.js';
interface Options {
  readonly driverState?: () => RetentionDriverState;
  readonly store: RetentionMetadata;
  readonly authorize: onRequestAsyncHookHandler;
  newId(): string;
  now(): string;
}
function scope(params: { organizationId: string; workspaceId: string }): WorkspaceScope {
  return { kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId };
}
/**
 * Decision 100: an Editor deletes one run, so the batch made for that is theirs to see, apply and discard. A batch of
 * the retention policy is for the organisation's Admins.
 */
async function requireBatch(
  store: RetentionMetadata,
  principal: Principal | undefined,
  at: { scope: WorkspaceScope; id: string },
): Promise<void> {
  if (!principal || allows(roleIn(principal, at.scope.workspaceId), 'admin')) return;
  const { kind } = await store.getPreview(at);
  if (kind !== 'manual') throw new ApiFault('forbidden');
}
const batchAt = (params: { organizationId: string; workspaceId: string; snapshotId: string }) => ({
  scope: scope(params),
  id: params.snapshotId.toLowerCase(),
});
/** Authenticated metadata-only maintenance; native originals stay owned by the driver. */
export function registerRetentionRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Retention authorization guard required');
  const dependencies = Object.freeze({ ...options });
  const store = dependencies.store;
  server.register(async (scoped) => {
    scoped.addHook('onRequest', dependencies.authorize);
    registerParentPreviews(scoped, dependencies);
    registerApiOperation(
      scoped,
      'previewWorkspaceRetention',
      async ({ params, body }) => {
        requireRule(body.scope.kind === 'workspace' && sameScope(scope(params), body.scope), 'not_found');
        return retentionPreview(
          await store.preview({
            id: dependencies.newId(),
            capturedAt: dependencies.now(),
            request: { ...body, scope: scope(params) },
          }),
        );
      },
      { bodyLimit: 12288 },
    );
    registerApiOperation(
      scoped,
      'applyWorkspaceRetention',
      async ({ params, body, principal }) => {
        requireRule(body.scope.kind === 'workspace' && sameScope(scope(params), body.scope), 'not_found');
        await requireBatch(store, principal, { scope: scope(params), id: body.snapshotId.toLowerCase() });
        return store.apply({
          id: dependencies.newId(),
          appliedAt: dependencies.now(),
          request: { ...body, scope: scope(params) },
        });
      },
      { bodyLimit: 12288 },
    );
    registerApiOperation(
      scoped,
      'previewRunDeletion',
      async ({ params, body }) => {
        requireRule(
          sameScope(scope(params), body.scope) && params.runId.toLowerCase() === body.runId.toLowerCase(),
          'not_found',
        );
        return retentionPreview(
          await store.previewRun({
            id: dependencies.newId(),
            capturedAt: dependencies.now(),
            request: { ...body, scope: scope(params) },
          }),
        );
      },
      { bodyLimit: 4096 },
    );
    registerApiOperation(scoped, 'getWorkspaceRetentionPreview', async ({ params, principal }) => {
      await requireBatch(store, principal, batchAt(params));
      return retentionPreview(await store.getPreview(batchAt(params)));
    });
    registerApiOperation(scoped, 'listWorkspaceRetention', async ({ params }) => {
      const value = await store.list(scope(params));
      return { ...value, items: value.items.map((item) => ({ ...item })) };
    });
    registerApiOperation(scoped, 'getWorkspaceRetentionStatus', async ({ params, principal }) => {
      await requireBatch(store, principal, batchAt(params));
      const value = await store.get(batchAt(params), Date.parse(dependencies.now()));
      return {
        ...value,
        items: value.items.map((item) => ({ ...item })),
        driverState: cleanupDriverState(dependencies.driverState),
      };
    });
    registerApiOperation(scoped, 'discardWorkspaceRetention', async ({ params, principal }) => {
      await requireBatch(store, principal, batchAt(params));
      return store.discard(batchAt(params), Date.parse(dependencies.now()));
    });
  });
}

function registerParentPreviews(scoped: FastifyInstance, dependencies: Options): void {
  const store = dependencies.store;
  registerApiOperation(
    scoped,
    'previewInstallationRetention',
    async ({ body }) => {
      requireRule(body.scope.kind === 'installation', 'not_found');
      return retentionTraversal(
        await store.previewParent({
          id: dependencies.newId(),
          capturedAt: dependencies.now(),
          request: { ...body, scope: { kind: 'installation' } },
        }),
      );
    },
    { bodyLimit: 12288 },
  );
  registerApiOperation(
    scoped,
    'previewOrganizationRetention',
    async ({ params, body }) => {
      const scope = { kind: 'organization' as const, organizationId: params.organizationId };
      requireRule(body.scope.kind === 'organization' && sameScope(scope, body.scope), 'not_found');
      return retentionTraversal(
        await store.previewParent({
          id: dependencies.newId(),
          capturedAt: dependencies.now(),
          request: { ...body, scope },
        }),
      );
    },
    { bodyLimit: 12288 },
  );
}
