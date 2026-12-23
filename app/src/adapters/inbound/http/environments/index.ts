import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { WorkspaceScope } from '@beetle/contracts/api';
import { settingsIssues } from '../../../../domain/environments/index.js';
import type { EnvironmentSettings } from '../../../../domain/environments/index.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import type { EnvironmentStore } from '../../../../ports/environments.js';
import { InvalidFields } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';

interface Options {
  store: EnvironmentStore;
  newId(): string;
  authorize: onRequestAsyncHookHandler;
}
const scope = (params: { organizationId: string; workspaceId: string }): WorkspaceScope => ({
  kind: 'workspace',
  organizationId: params.organizationId,
  workspaceId: params.workspaceId,
});
/** The store refuses these too; here the fields are named. */
function requireUsable(settings: EnvironmentSettings): void {
  const issues = settingsIssues(settings);
  if (issues.length) throw new InvalidFields(issues);
}
export function registerEnvironmentRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Environment authorization guard required');
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerApiOperation(scoped, 'listEnvironments', ({ params }) => options.store.list(scope(params)));
    registerApiOperation(scoped, 'getEnvironment', ({ params }) =>
      options.store.get(scope(params), params.environmentId),
    );
    registerApiOperation(
      scoped,
      'createEnvironment',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        requireUsable(body);
        return options.store.create(options.newId(), body);
      },
      { bodyLimit: 131072 },
    );
    registerApiOperation(
      scoped,
      'updateEnvironment',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        requireUsable(body);
        return options.store.update(params.environmentId, body);
      },
      { bodyLimit: 131072 },
    );
    registerApiOperation(
      scoped,
      'archiveEnvironment',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        return options.store.archive(params.environmentId, body);
      },
      { bodyLimit: 4096 },
    );
  });
}
