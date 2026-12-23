import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import { valueIssues } from '../../../../domain/environments/index.js';
import type { SecretReference } from '../../../../domain/environments/index.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import type { EnvironmentStore } from '../../../../ports/environments.js';
import { InvalidFields } from '../api-errors.js';
import { registerApiOperation } from '../api-route.js';

interface Options {
  store: EnvironmentStore;
  newId(): string;
  authorize: onRequestAsyncHookHandler;
}
const organization = (params: { organizationId: string }) =>
  ({ kind: 'organization', organizationId: params.organizationId }) as const;
const workspace = (params: { organizationId: string; workspaceId: string }) =>
  ({ kind: 'workspace', organizationId: params.organizationId, workspaceId: params.workspaceId }) as const;
const BODY = { bodyLimit: 1_048_576 };
/** The store refuses these too; here the fields are named. */
function requireUsable(body: { values: string; secrets?: readonly SecretReference[] }): void {
  const issues = valueIssues(body.values, body.secrets);
  if (issues.length) throw new InvalidFields(issues.slice(0, 16));
}
function registerDefinitions(scoped: FastifyInstance, options: Options): void {
  registerApiOperation(scoped, 'listEnvironments', ({ params }) => options.store.list(organization(params)));
  registerApiOperation(scoped, 'getEnvironment', ({ params }) =>
    options.store.get(organization(params), params.environmentId),
  );
  registerApiOperation(
    scoped,
    'createEnvironment',
    ({ params, body }) => {
      requireRule(sameScope(organization(params), body.scope), 'not_found');
      requireUsable(body);
      return options.store.create(options.newId(), body);
    },
    BODY,
  );
  registerApiOperation(
    scoped,
    'updateEnvironment',
    ({ params, body }) => {
      requireRule(sameScope(organization(params), body.scope), 'not_found');
      requireUsable(body);
      return options.store.update(params.environmentId, body);
    },
    BODY,
  );
  registerApiOperation(
    scoped,
    'archiveEnvironment',
    ({ params, body }) => {
      requireRule(sameScope(organization(params), body.scope), 'not_found');
      return options.store.archive(params.environmentId, body);
    },
    { bodyLimit: 4096 },
  );
}
function registerAdditions(scoped: FastifyInstance, options: Options): void {
  registerApiOperation(scoped, 'listWorkspaceEnvironments', ({ params }) =>
    options.store.listWorkspace(workspace(params)),
  );
  registerApiOperation(
    scoped,
    'putWorkspaceValues',
    ({ params, body }) => {
      requireRule(sameScope(workspace(params), body.scope), 'not_found');
      requireUsable(body);
      return options.store.putWorkspaceValues(params.environmentId, body);
    },
    BODY,
  );
  registerApiOperation(scoped, 'getLocalValues', ({ params }) =>
    options.store.getLocalValues(organization(params), params.environmentId),
  );
  registerApiOperation(
    scoped,
    'putLocalValues',
    ({ params, body }) => {
      requireRule(sameScope(organization(params), body.scope), 'not_found');
      requireUsable(body);
      return options.store.putLocalValues(params.environmentId, body);
    },
    BODY,
  );
}
export function registerEnvironmentRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Environment authorization guard required');
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerDefinitions(scoped, options);
    registerAdditions(scoped, options);
  });
}
