import type { FastifyInstance, FastifyRequest } from 'fastify';
import { encodeJson } from '@beetle/contracts';
import { API_MAXIMUM_JSON_BYTES, apiMessageSchemas, apiOperations } from '@beetle/contracts/api';
import type { ApiOperation, ApiOperationInput, ApiTypes } from '@beetle/contracts/api';
import {
  decodeEnvironmentQuery,
  decodeAuditQuery,
  decodeInputColumnsQuery,
  decodePageQuery,
  decodeMetricSamplesQuery,
  decodeRunListQuery,
  decodeSuiteListQuery,
} from './page-query.js';
import { ResponseContractError } from './schema-compilers.js';
import { ApiFault } from './api-errors.js';
import { principalOf, setAuditDetail } from './access/context.js';
import { actingAs } from '../../outbound/sqlite/access/acting.js';
import type { Principal } from '../../../domain/access/index.js';

type NamedOperation<N extends ApiOperation['name']> = Extract<ApiOperation, { name: N }>;
type OperationInputs = { [O in ApiOperation as O['name']]: ApiOperationInput<O> };
type OperationReplies = { [O in ApiOperation as O['name']]: ApiTypes[O['response']] };
/** Decision 077: the caller the guard resolved, for the few handlers whose answer depends on who asks. */
export interface Caller {
  readonly principal?: Principal | undefined;
  /** Says what a change did, for its audit row. Never pass a secret. */
  readonly note?: (detail: string) => void;
}
export type ApiHandler<N extends ApiOperation['name']> = (
  input: OperationInputs[N] & Caller,
) => Promise<OperationReplies[N]>;
export interface ApiRouteOptions {
  bodyLimit?: number;
  /** Transport-owned lifetime; normal request-body completion is not cancellation. */
  signalFor?: (request: FastifyRequest) => AbortSignal;
}

function input<N extends ApiOperation['name']>(
  operation: NamedOperation<N>,
  request: FastifyRequest,
  signalFor: ApiRouteOptions['signalFor'],
): OperationInputs[N] & Caller {
  const signal = signalFor?.(request);
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error('Invalid operation signal');
  return {
    ...('params' in operation ? { params: request.params } : {}),
    ...('query' in operation ? { query: request.query } : {}),
    ...('request' in operation ? { body: request.body } : {}),
    ...(signal === undefined ? {} : { signal }),
    principal: principalOf(request),
    note: (detail: string) => setAuditDetail(request, detail),
  } as OperationInputs[N] & Caller;
}
function bodyLimit(operation: ApiOperation, requested: number | undefined): number | undefined {
  if (
    requested !== undefined &&
    (!Number.isSafeInteger(requested) || requested < 1 || requested > API_MAXIMUM_JSON_BYTES)
  ) {
    throw new RangeError('Invalid operation body limit');
  }
  return requested ?? (operation.name === 'createSuiteRevision' ? API_MAXIMUM_JSON_BYTES : undefined);
}

/** Snapshot before Fastify can choose its string/buffer/stream serializer bypass. */
function jsonObject(value: unknown): object {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ResponseContractError();
    return JSON.parse(encodeJson(value, API_MAXIMUM_JSON_BYTES)) as object;
  } catch {
    throw new ResponseContractError();
  }
}

export function apiRoutePath(path: ApiOperation['path']): string {
  return path.replace(/\{([A-Za-z]+)\}/g, ':$1');
}

/** Register only shipped operations, after compiler and authentication setup.
 * Handlers receive validated DTOs, never a reply or transport response object.
 * Artifact/SSE byte routes have a separate bounded transfer owner.
 */
export function registerApiOperation<N extends ApiOperation['name']>(
  server: FastifyInstance,
  name: N,
  handler: ApiHandler<N>,
  options: ApiRouteOptions & { cacheControl?: (reply: OperationReplies[N]) => string } = {},
): void {
  const operation = apiOperations.find((candidate) => candidate.name === name) as NamedOperation<N> | undefined;
  if (!operation) throw new Error('Unknown API operation');
  if (operation.implementation !== 'implemented') throw new Error('API operation is planned, not implemented');
  const limit = bodyLimit(operation, options.bodyLimit);
  const signalFor = options.signalFor;
  server.route({
    method: operation.method,
    url: apiRoutePath(operation.path),
    ...(limit === undefined ? {} : { bodyLimit: limit }),
    schema: {
      ...('params' in operation ? { params: apiMessageSchemas[operation.params] } : {}),
      ...('query' in operation ? { querystring: apiMessageSchemas[operation.query] } : {}),
      ...('request' in operation ? { body: apiMessageSchemas[operation.request] } : {}),
      response: { [operation.successStatus]: apiMessageSchemas[operation.response] },
    },
    preValidation: async (request) => {
      if ('query' in operation) {
        const decoded =
          operation.query === 'AuditQuery'
            ? decodeAuditQuery(request.query)
            : operation.query === 'InputColumnsQuery'
              ? decodeInputColumnsQuery(request.query)
              : operation.query === 'RunMetricSamplesQuery'
                ? decodeMetricSamplesQuery(request.query)
                : operation.query === 'RunListQuery'
                  ? decodeRunListQuery(request.query)
                  : operation.query === 'SuiteListQuery'
                    ? decodeSuiteListQuery(request.query)
                    : operation.query === 'EnvironmentQuery'
                      ? decodeEnvironmentQuery(request.query)
                      : decodePageQuery(request.query);
        if (!decoded.ok) throw new ApiFault('malformed_request');
        request.query = decoded.value;
      }
    },
    handler: async (request, reply) => {
      const value = await actingAs(principalOf(request), () => handler(input(operation, request, signalFor)));
      const result = jsonObject(value);
      if (options.cacheControl) reply.header('Cache-Control', options.cacheControl(value));
      return reply.code(operation.successStatus).send(result);
    },
  });
}
