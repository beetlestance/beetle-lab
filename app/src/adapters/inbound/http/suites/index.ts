import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { SuiteEnvironments, WorkspaceScope } from '@beetle/contracts/api';
import { partIssues } from '../../../../domain/environments/index.js';
import type { SuiteStore, SuiteReader } from '../../../../ports/suites.js';
import {
  deleteSuite,
  mutateSuite,
  getSuite,
  getRevision,
  listSuites,
  listRevisions,
} from '../../../../application/suites/index.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import { registerApiOperation } from '../api-route.js';
import { InvalidFields } from '../api-errors.js';
import { k6ConfigSchema } from '../../../outbound/execution-profiles/schema.js';
interface Options {
  store: SuiteStore;
  reader: SuiteReader;
  newId(): string;
  digest(value: string): string;
  /** Server clock for revision `savedAt`; excluded from the replayed intent. */
  now(): string;
  authorize: onRequestAsyncHookHandler;
}
const scope = (params: { organizationId: string; workspaceId: string }): WorkspaceScope => ({
  kind: 'workspace',
  organizationId: params.organizationId,
  workspaceId: params.workspaceId,
});
/** The store refuses an invalid configuration too; this names the fields so the author can fix them. */
function requireValidConfig(config: unknown): void {
  const issues = k6ConfigSchema.issues(config);
  if (issues.length) throw new InvalidFields(issues.map((issue) => ({ ...issue, path: `/config${issue.path}` })));
}
/** An environment part names only requests and files the configuration has. */
function requireKnownPart(config: Record<string, unknown>, part: SuiteEnvironments): void {
  const issues = partIssues(config, part);
  if (issues.length) throw new InvalidFields(issues.slice(0, 16));
}
/** Generated operations behind the existing local pairing/origin/CSRF fence. */
export function registerSuiteRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Suite authorization guard required');
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerApiOperation(scoped, 'listSuites', ({ params, query }) =>
      listSuites({ scope: scope(params), ...query }, options.reader),
    );
    registerApiOperation(scoped, 'getSuite', ({ params }) =>
      getSuite({ scope: scope(params), id: params.suiteId }, options.reader),
    );
    registerApiOperation(scoped, 'listSuiteRevisions', ({ params, query }) =>
      listRevisions({ scope: scope(params), suiteId: params.suiteId, ...query }, options.reader),
    );
    registerApiOperation(scoped, 'getSuiteRevision', ({ params }) =>
      getRevision({ scope: scope(params), id: params.revisionId }, options.reader),
    );
    registerApiOperation(
      scoped,
      'combineSuites',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        return options.reader.combineSuites(body);
      },
      { bodyLimit: 4096 },
    );
    registerApiOperation(scoped, 'createSuite', ({ params, body }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      return mutateSuite({ operation: { kind: 'createSuite', id: options.newId(), request: body }, ...options });
    });
    registerApiOperation(scoped, 'patchSuite', ({ params, body }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      return mutateSuite({ operation: { kind: 'patchSuite', id: params.suiteId, request: body }, ...options });
    });
    registerApiOperation(scoped, 'deleteSuite', async ({ params, body, note }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      // Read first: the audit row can only name the suite while it exists. A replay finds none and still answers.
      const suite = await getSuite({ scope: body.scope, id: params.suiteId }, options.reader).catch(() => undefined);
      const receipt = await deleteSuite({ id: params.suiteId, request: body, ...options });
      if (suite) note?.(suite.name);
      return receipt;
    });
    registerApiOperation(scoped, 'createSuiteRevision', ({ params, body }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      // With variables the configuration is checked per environment, where the store knows the values.
      if (body.environments) requireKnownPart(body.config, body.environments);
      else if (body.environments === null || !JSON.stringify(body.config).includes('${'))
        requireValidConfig(body.config);
      return mutateSuite({
        operation: {
          kind: 'createSuiteRevision',
          id: options.newId(),
          suiteId: params.suiteId,
          savedAt: options.now(),
          request: body,
        },
        ...options,
      });
    });
  });
}
