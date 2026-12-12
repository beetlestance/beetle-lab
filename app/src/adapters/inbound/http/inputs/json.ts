import type { FastifyInstance } from 'fastify';
import { encodeJson } from '@beetle/contracts';
import type { InputReceipt, WorkspaceScope } from '@beetle/contracts/api';
import { requireRule, sameScope } from '../../../../domain/namespaces/index.js';
import type {
  InputControl,
  InputControlResult,
  InputKey,
  InputPage,
  InputRecord,
  InputUsagePage,
} from '../../../../ports/inputs.js';
import { registerInputColumns } from './columns.js';
import { registerApiOperation } from '../api-route.js';
import type { ApiRouteOptions } from '../api-route.js';
import { ResponseContractError } from '../schema-compilers.js';
import { ApiFault } from '../api-errors.js';
import type { RequestLifetimes } from './lifetime.js';
import type { InputRouteOptions } from './types.js';
import { scope } from './validation.js';
import { checkedRecord } from './response.js';

function matchScope(route: WorkspaceScope, body: WorkspaceScope): void {
  requireRule(sameScope(route, body), 'not_found');
}
function pageSnapshot(value: InputPage): InputPage {
  try {
    return JSON.parse(encodeJson(value, 1_048_576)) as InputPage;
  } catch {
    throw new ResponseContractError();
  }
}
function usageSnapshot(value: InputUsagePage): InputUsagePage {
  try {
    return JSON.parse(encodeJson(value, 262_144)) as InputUsagePage;
  } catch {
    throw new ResponseContractError();
  }
}
export function registerJson(server: FastifyInstance, options: InputRouteOptions, owners: RequestLifetimes): void {
  const routeOptions = {
    bodyLimit: 65_536,
    signalFor: (request: Parameters<RequestLifetimes['forRequest']>[0]) => owners.forRequest(request).signal,
  };
  async function control(command: InputControl, signal: AbortSignal | undefined) {
    const owner = owners.forSignal(signal);
    return owner.run(() => options.inputs.control(command, { signal: owner.signal }));
  }
  registerApiOperation(
    server,
    'createInput',
    async ({ params, body, signal }) => {
      matchScope(scope(params), body.scope);
      const result = await control({ kind: 'createInput', id: options.newId(), request: body }, signal);
      if (!('state' in result)) throw new ResponseContractError();
      return checkedRecord(result);
    },
    routeOptions,
  );
  registerApiOperation(
    server,
    'listInputs',
    async ({ params, query, signal }) => {
      const owner = owners.forSignal(signal);
      const routeScope = scope(params);
      const result = await owner.run(() => options.inputs.list({ scope: routeScope, ...query }));
      return { ...pageSnapshot(result), scope: routeScope };
    },
    routeOptions,
  );
  registerApiOperation(
    server,
    'getInput',
    async ({ params, signal }) => {
      const owner = owners.forSignal(signal);
      return checkedRecord(await owner.run(() => options.inputs.get({ scope: scope(params), id: params.inputId })));
    },
    routeOptions,
  );
  registerApiOperation(
    server,
    'listInputUsage',
    async ({ params, query, signal }) => {
      const owner = owners.forSignal(signal);
      const routeScope = scope(params);
      const key = { scope: routeScope, id: params.inputId };
      const page = await owner.run(() => options.inputs.usage({ key, ...query }));
      return { scope: routeScope, inputId: params.inputId.toLowerCase(), ...usageSnapshot(page) };
    },
    routeOptions,
  );
  registerInputColumns(server, options, owners, routeOptions);
  registerControls(server, control, routeOptions, async (key, expectedVersion, signal) => {
    if (options.gate?.phase() !== 'draining') return;
    const owner = owners.forSignal(signal);
    drainDiscard(await owner.run(() => options.inputs.get(key)), expectedVersion);
  });
}

/**
 * Under an app drain the administrator may discard an upload still staging, so its count can
 * reach zero; nothing is discarded for them. Any other input is refused as under the fence, and
 * a staging one only at its current version, so the store's version check pins the state and a
 * refusal writes nothing. An accepted discard (`deleting`/`deleted`) passes, so a retry replays
 * its receipt or is refused by the store without a write.
 */
export function drainDiscard(record: InputRecord, expectedVersion: number): void {
  if (record.state === 'deleting' || record.state === 'deleted') return;
  if (record.state !== 'staging') throw new ApiFault('upgrade_pending');
  requireRule(record.version === expectedVersion, 'conflict');
}

type Control = (command: InputControl, signal: AbortSignal | undefined) => Promise<InputControlResult>;
type Discard = (key: InputKey, expectedVersion: number, signal: AbortSignal | undefined) => Promise<void>;
/** Seal and delete return a 202 acceptance receipt; rename returns the renamed record. */
function registerControls(
  server: FastifyInstance,
  control: Control,
  routeOptions: ApiRouteOptions,
  discard: Discard,
): void {
  const transition = async (command: InputControl, signal: AbortSignal | undefined): Promise<InputReceipt> => {
    const result = await control(command, signal);
    if (!('acceptedVersion' in result)) throw new ResponseContractError();
    return result;
  };
  registerApiOperation(
    server,
    'sealInput',
    async ({ params, body, signal }) => {
      matchScope(scope(params), body.scope);
      return transition({ kind: 'sealInput', id: params.inputId, request: body }, signal);
    },
    routeOptions,
  );
  registerApiOperation(
    server,
    'deleteInput',
    async ({ params, body, signal }) => {
      matchScope(scope(params), body.scope);
      await discard({ scope: scope(params), id: params.inputId }, body.expectedVersion, signal);
      return transition({ kind: 'deleteInput', id: params.inputId, request: body }, signal);
    },
    routeOptions,
  );
  registerApiOperation(
    server,
    'patchInput',
    async ({ params, body, signal }) => {
      matchScope(scope(params), body.scope);
      const result = await control({ kind: 'renameInput', id: params.inputId, request: body }, signal);
      if (!('state' in result)) throw new ResponseContractError();
      return checkedRecord(result);
    },
    routeOptions,
  );
}
