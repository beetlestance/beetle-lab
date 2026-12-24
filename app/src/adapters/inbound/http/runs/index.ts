import type { FastifyInstance, onRequestAsyncHookHandler } from 'fastify';
import type { WorkspaceScope } from '@beetle/contracts/api';
import type { IntentDigest } from '../../../../application/namespaces/index.js';
import {
  cancelRun,
  clearRunSetAside,
  enqueueRun,
  getRun,
  listRuns,
  pinRun,
  retryRun,
  setRunNote,
} from '../../../../application/runs/index.js';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import type { ClearedSetAside, RunMetadata, RunReader } from '../../../../ports/runs.js';
import type { RunResultReader } from '../../../../ports/run-results.js';
import type { RunEventReader } from '../../../../ports/run-events.js';
import type { ApiError } from '@beetle/contracts/api';
import { registerRunEventStreamRoute } from '../run-event-stream/index.js';
import { getEvents } from './events.js';
import { getResult } from './result.js';
import { registerApiOperation } from '../api-route.js';
import { startGate } from '../access/enforce.js';
import { faultMessage } from '../api-errors.js';

interface Options {
  store: Omit<RunMetadata, keyof RunReader>;
  reader: RunReader;
  newId(): string;
  digest: IntentDigest;
  now(): string;
  authorize: onRequestAsyncHookHandler;
  resultReader?: RunResultReader;
  eventReader?: RunEventReader;
  /** Storage error bridge; with it, the run event stream is served beside listRunEvents (decision 047). */
  classify?: (error: unknown) => ApiError['code'] | undefined;
  /** Decision 064: told after each committed set-aside clearance (the deletion runtime's signal). */
  onSetAsideCleared?: (cleared: ClearedSetAside) => void;
}
const scope = (params: { organizationId: string; workspaceId: string }): WorkspaceScope => ({
  kind: 'workspace',
  organizationId: params.organizationId,
  workspaceId: params.workspaceId,
});

function registerStream(server: FastifyInstance, options: Options): void {
  if (!options.classify) return;
  const { eventReader: reader, reader: runs, authorize, classify } = options;
  registerRunEventStreamRoute(server, { reader, runs, authorize, classify });
}

/** New Runs: createRun and its retry (decision 050) each allocate two IDs and one timestamp. */
function registerIntake(scoped: FastifyInstance, options: Options): void {
  registerApiOperation(
    scoped,
    'retryRun',
    ({ params, body }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      return retryRun({
        operation: {
          kind: 'retryRun',
          id: options.newId(),
          attemptId: options.newId(),
          requestedAt: options.now(),
          retryOf: params.runId,
          request: body,
        },
        digest: options.digest,
        store: options.store,
      });
    },
    { bodyLimit: 65536 },
  );
  registerApiOperation(
    scoped,
    'createRun',
    ({ params, body }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      return enqueueRun({
        operation: {
          kind: 'createRun',
          id: options.newId(),
          attemptId: options.newId(),
          requestedAt: options.now(),
          request: body,
        },
        digest: options.digest,
        store: options.store,
      });
    },
    { bodyLimit: 65536 },
  );
}

/** A run's resolved configuration, and what a start in an environment would run. Neither changes anything. */
function registerResolved(scoped: FastifyInstance, options: Options): void {
  registerApiOperation(scoped, 'getRunConfig', ({ params }) =>
    options.reader.getRunConfig({ scope: scope(params), id: params.runId }),
  );
  registerApiOperation(
    scoped,
    'previewRun',
    async ({ params, body, principal }) => {
      requireRule(sameScope(scope(params), body.scope), 'not_found');
      const preview = await options.reader.previewRun(body);
      // A start is refused at the route before any environment rule, so the preview says that first.
      const gate = startGate(principal, params);
      return gate ? { ...preview, refusal: faultMessage(gate) } : preview;
    },
    { bodyLimit: 4096 },
  );
}
/** Metadata enqueue/cancellation/pin/read only; no direct dispatch or engine effects. */
export function registerRunRoutes(server: FastifyInstance, options: Options): void {
  if (typeof options.authorize !== 'function') throw new Error('Run authorization guard required');
  registerStream(server, options);
  server.register(async (scoped) => {
    scoped.addHook('onRequest', options.authorize);
    registerResolved(scoped, options);
    registerApiOperation(scoped, 'listRuns', ({ params, query }) =>
      listRuns({ scope: scope(params), ...query }, options.reader),
    );
    registerApiOperation(scoped, 'getRun', ({ params }) =>
      getRun({ scope: scope(params), id: params.runId }, options.reader),
    );
    registerApiOperation(scoped, 'getRunResult', ({ params }) =>
      getResult({ scope: scope(params), id: params.runId }, options.resultReader, options.reader),
    );
    registerApiOperation(scoped, 'listRunEvents', ({ params, query }) =>
      getEvents({ scope: scope(params), id: params.runId, ...query }, options.eventReader),
    );
    registerApiOperation(
      scoped,
      'cancelRun',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        return cancelRun({
          operation: { kind: 'cancelRun', id: params.runId, request: body },
          digest: options.digest,
          store: options.store,
        });
      },
      { bodyLimit: 65536 },
    );
    for (const name of ['pinRun', 'unpinRun'] as const)
      registerApiOperation(
        scoped,
        name,
        ({ params, body }) => {
          requireRule(sameScope(scope(params), body.scope), 'not_found');
          return pinRun({
            operation: { kind: name, id: params.runId, requestedAt: options.now(), request: body },
            digest: options.digest,
            store: options.store,
          });
        },
        { bodyLimit: 4096 },
      );
    // Decision 064: owner session only; the automation allow-list and the upgrade fence refuse it.
    registerApiOperation(
      scoped,
      'clearRunSetAside',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        return clearRunSetAside({
          command: { kind: 'clearRunSetAside', id: params.runId, clearedAt: options.now(), request: body },
          store: options.store,
          onCleared: options.onSetAsideCleared,
        });
      },
      { bodyLimit: 4096 },
    );
    registerApiOperation(
      scoped,
      'setRunNote',
      ({ params, body }) => {
        requireRule(sameScope(scope(params), body.scope), 'not_found');
        return setRunNote({
          operation: { kind: 'setRunNote', id: params.runId, request: body, updatedAt: options.now() },
          digest: options.digest,
          store: options.store,
        });
      },
      { bodyLimit: 65536 },
    );
    registerIntake(scoped, options);
  });
}
