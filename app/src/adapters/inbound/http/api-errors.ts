import type { IncomingMessage } from 'node:http';
import { MetricReadError } from '../../../ports/run-metrics.js';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { TOKEN_PERMISSION_LABELS } from '@beetle/contracts/api';
import { CANNOT_START_AS_PLANNED } from '@beetle/contracts/run-plan';
import type { ApiError, TokenPermission } from '@beetle/contracts/api';
import { SemanticError } from '../../../domain/namespaces/index.js';
import { checkedSettingsFields } from '../../../domain/settings/index.js';
import { InputByteError } from '../../../ports/input-bytes.js';
import { InputDependencyError } from '../../../ports/inputs.js';
import { NamespaceBlockedError } from '../../../ports/namespace-deletion.js';
import { SetAsideClearanceRefused } from '../../../ports/runs.js';
import { validateApi } from '@beetle/contracts/api';
import { fieldIssues } from './api-field-issues.js';
import type { FieldIssue } from './api-field-issues.js';
import { asRequest } from '../../outbound/sqlite/access/acting.js';
import { registerRequestTracing } from './request-tracing.js';
import type { InputByteErrorCode } from '../../../ports/input-bytes.js';

type Code = ApiError['code'];
const errors = {
  malformed_request: [400, 'Malformed request', false],
  unpaired: [401, 'Pairing required', false],
  forbidden: [403, 'Access denied', false],
  not_found: [404, 'Resource not found', false],
  conflict: [409, 'Version or intent conflict', false],
  body_limit: [413, 'Body limit exceeded', false],
  invalid_value: [422, 'Invalid value', false],
  search_too_broad: [422, 'Search is too broad; refine the query', false],
  search_indexing: [503, 'Search index is being prepared; retry this query', true],
  capacity_unavailable: [503, 'Capacity unavailable', true],
  storage_unavailable: [503, 'Storage unavailable', true],
  cursor_expired: [409, 'Cursor expired', false],
  protected_dependency: [409, 'Protected dependency', false],
  internal_error: [500, 'Internal error', false],
  rate_limited: [429, 'Too many requests', true],
  upgrade_pending: [503, 'Paused for upgrade', true],
  storage_stalled: [503, 'Storage stalled', true],
  artifact_expired: [410, 'Artifact expired', false],
  sign_in_required: [401, 'Sign-in required', false],
  token_invalid: [401, 'Automation token invalid', false],
} as const satisfies Record<Code, readonly [number, ApiError['message'], boolean]>;

/** Transport owners may select only fixed public codes; raw messages are ignored. */
export class ApiFault extends Error {
  readonly statusCode: number;
  constructor(readonly code: Code) {
    super('API operation failed');
    this.name = 'ApiFault';
    this.statusCode = knownCode(code) ? errors[code][0] : 500;
  }
}
/**
 * A Host/Origin refusal that names the allowed origin (decision 035). Only the session guard
 * creates it, after its loopback-peer check; the reply still carries the schema-checked value only.
 */
export class OriginRefusal extends ApiFault {
  constructor(readonly allowedOrigin: string) {
    super('forbidden');
    this.name = 'OriginRefusal';
  }
}
/** Decision 081: a token without a permission asked for an operation that needs it. Same code, a plainer message. */
export class PermissionRequired extends ApiFault {
  constructor(readonly permission: TokenPermission) {
    super('forbidden');
    this.name = 'PermissionRequired';
  }
}
/** What a caller is told when a gate refuses them: the permission their token lacks, else the fixed words. */
export function faultMessage(fault: ApiFault): ApiError['message'] {
  return fault instanceof PermissionRequired ? permissionMessage(fault) : apiErrorResponse(fault.code).body.message;
}
const permissionMessage = ({ permission }: PermissionRequired): ApiError['message'] =>
  `This token does not have the ${TOKEN_PERMISSION_LABELS[permission]} permission` as ApiError['message'];
/** Another large download holds the one place. Same code, a plainer message. */
export class TransferBusy extends ApiFault {
  constructor() {
    super('capacity_unavailable');
    this.name = 'TransferBusy';
  }
}
/** This installation cannot encrypt, so no secret can be set; everything else works. */
export class SecretsUnavailable extends ApiFault {
  constructor() {
    super('invalid_value');
    this.name = 'SecretsUnavailable';
  }
}
/** An invalid value whose fields are already named in the public, value-free form. */
export class InvalidFields extends ApiFault {
  constructor(readonly fields: ApiError['fields']) {
    super('invalid_value');
    this.name = 'InvalidFields';
  }
}
export interface ApiErrorOptions {
  /** Composition maps concrete adapter errors without coupling HTTP to storage. */
  classify?: (error: unknown) => Code | undefined;
  /** Optional fixed protection reason; only the closed contract values are emitted. */
  explain?: (error: unknown) => Reason | undefined;
  /** Closed field categories supplied by trusted composition, never raw paths or values. */
  fieldIssue?: (error: unknown) => FieldIssue | undefined;
  /** Settings leaf pointers from a settings refusal; only the closed settings set is echoed. */
  settingsFields?: (error: unknown) => readonly unknown[];
  /** The two output limits of a start whose recordings have no room. */
  outputRoom?: (error: unknown) => unknown;
  /** Why a run cannot start in an environment. */
  runProblems?: (error: unknown) => unknown;
  /** The two numbers of a start no agent can hold. */
  largestRun?: (error: unknown) => unknown;
}
type Reason = NonNullable<ApiError['reason']>;
const reasons: readonly Reason[] = [
  'active',
  'pinned',
  'pin_limit',
  'cleanup_in_progress',
  'unfinished',
  'not_empty',
  // Decision 064: a refused set-aside clearance names why, from its own closed set.
  'not_set_aside',
  'event_history_mismatch',
  'copy_release_mismatch',
  'output_mismatch',
  'absence_mismatch',
  'charge_mismatch',
  'deletion_mismatch',
];
function reasonFor(error: unknown, explain: ApiErrorOptions['explain']): Reason | undefined {
  try {
    const reason =
      error instanceof NamespaceBlockedError || error instanceof SetAsideClearanceRefused
        ? error.reason
        : explain?.(error);
    return reasons.includes(reason as Reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}

function ownCode(error: unknown): unknown {
  if (error === null || typeof error !== 'object') return undefined;
  const property = Object.getOwnPropertyDescriptor(error, 'code');
  return property && 'value' in property ? property.value : undefined;
}
function knownCode(value: unknown): value is Code {
  return typeof value === 'string' && Object.hasOwn(errors, value);
}
const frameworkCodes = new Map<string, Code>([
  ['FST_ERR_CTP_BODY_TOO_LARGE', 'body_limit'],
  ['FST_ERR_VALIDATION', 'malformed_request'],
  ['FST_ERR_CTP_INVALID_JSON_BODY', 'malformed_request'],
  ['FST_ERR_CTP_EMPTY_JSON_BODY', 'malformed_request'],
  ['FST_ERR_CTP_INVALID_MEDIA_TYPE', 'malformed_request'],
  ['FST_ERR_CTP_INVALID_CONTENT_LENGTH', 'malformed_request'],
  ['FST_ERR_BAD_URL', 'malformed_request'],
  ['FST_ERR_MAX_PARAM_LENGTH', 'malformed_request'],
]);
const inputCodes = {
  invalid_input: 'malformed_request',
  busy: 'capacity_unavailable',
  capacity_unavailable: 'capacity_unavailable',
  closed: 'storage_unavailable',
  cancelled: 'storage_unavailable',
  custody_missing: 'storage_unavailable',
  integrity: 'storage_unavailable',
  io: 'storage_unavailable',
  cleanup: 'storage_unavailable',
} as const satisfies Record<InputByteErrorCode, Code>;
function inputCode(code: unknown): Code {
  return typeof code === 'string' && Object.hasOwn(inputCodes, code)
    ? inputCodes[code as InputByteErrorCode]
    : 'internal_error';
}
function metricCode(code: unknown): Code {
  return code === 'invalid_input'
    ? 'malformed_request'
    : code === 'busy'
      ? 'capacity_unavailable'
      : 'storage_unavailable';
}
function portCode(error: unknown, code: unknown): Code | undefined {
  if (error instanceof MetricReadError) return metricCode(code);
  if (error instanceof InputByteError) return inputCode(code);
  if (error instanceof InputDependencyError) return 'protected_dependency';
  if (error instanceof NamespaceBlockedError || error instanceof SetAsideClearanceRefused) return 'conflict';
  return undefined;
}
function codeFor(error: unknown, classify: ApiErrorOptions['classify']): Code {
  try {
    const code = ownCode(error);
    const port = portCode(error, code);
    if (port) return port;
    if ((error instanceof ApiFault || error instanceof SemanticError) && knownCode(code)) return code;
    const framework = typeof code === 'string' ? frameworkCodes.get(code) : undefined;
    if (framework) return framework;
    const mapped = classify?.(error);
    return knownCode(mapped) ? mapped : 'internal_error';
  } catch {
    return 'internal_error';
  }
}
/** Fixed body factory for byte routes whose HTTP semantics require e.g.416. */
export function apiErrorResponse(code: Code, reason?: Reason): { status: number; body: ApiError } {
  const [status, message, retryable] = errors[code];
  const body: ApiError = { code, message, retryable, requestId: randomUUID(), fields: [] };
  return { status, body: reason === undefined ? body : { ...body, reason } };
}
/** Only a schema-valid bounded blocker list is echoed; anything else keeps the fixed body. */
function dependencies(error: unknown): Pick<ApiError, 'dependencies' | 'blockers'> {
  try {
    if (error instanceof NamespaceBlockedError) {
      const checked = validateApi('NamespaceBlockers', JSON.parse(JSON.stringify(error.blockers)));
      return checked.ok ? { blockers: checked.value } : {};
    }
    if (!(error instanceof InputDependencyError)) return {};
    const checked = validateApi('ProtectedDependencies', JSON.parse(JSON.stringify(error.dependencies)));
    return checked.ok ? { dependencies: checked.value } : {};
  } catch {
    return {};
  }
}
/** Only a schema-valid loopback origin is named; anything else keeps the bare refusal. */
function allowedOrigin(error: unknown, code: Code): Pick<ApiError, 'allowedOrigin'> {
  if (code !== 'forbidden' || !(error instanceof OriginRefusal)) return {};
  const value = error.allowedOrigin;
  const checked = validateApi('ApiError', { ...apiErrorResponse('forbidden').body, allowedOrigin: value });
  return checked.ok ? { allowedOrigin: value } : {};
}
type Detail = Pick<ApiError, 'fields'> & Partial<Pick<ApiError, 'message'>>;
const knownDetail = (known: (typeof fieldIssues)[keyof typeof fieldIssues]): Detail => ({
  fields: 'field' in known ? [{ ...known.field }] : [],
  ...('message' in known ? { message: known.message } : {}),
});
function fieldErrors(error: unknown, code: Code, options: ApiErrorOptions): Detail {
  try {
    if (error instanceof InvalidFields) return { fields: error.fields.slice(0, 16) };
    if (code === 'invalid_value') {
      const settings = checkedSettingsFields(options.settingsFields?.(error));
      if (settings.length > 0) return { fields: settings };
    }
    const issue = options.fieldIssue?.(error);
    const known = issue ? fieldIssues[issue] : undefined;
    if (known && known.code === code) return knownDetail(known);
  } catch {
    /* A failed diagnostic must not replace or broaden the original failure. */
  }
  return { fields: [] };
}
const NO_ROOM = "The recordings do not fit the run's output limit";
/** Only a schema-valid pair of byte limits is echoed, with its fixed message. */
function noRoom(error: unknown, code: Code, options: ApiErrorOptions): Partial<ApiError> {
  if (code !== 'invalid_value') return {};
  try {
    const outputRoom = options.outputRoom?.(error);
    if (outputRoom === undefined) return {};
    const checked = validateApi('ApiError', { ...apiErrorResponse(code).body, message: NO_ROOM, outputRoom });
    return checked.ok
      ? { message: NO_ROOM, outputRoom: checked.value.outputRoom!, fields: [{ path: '/recordings', code: 'range' }] }
      : {};
  } catch {
    return {};
  }
}
const TOO_LARGE = 'No agent that may run this suite is large enough for this CPU and memory';
/** Only a schema-valid pair of numbers is echoed, with its fixed message. */
function tooLarge(error: unknown, code: Code, options: ApiErrorOptions): Partial<ApiError> {
  if (code !== 'invalid_value') return {};
  try {
    const largestRun = options.largestRun?.(error);
    if (largestRun === undefined) return {};
    const checked = validateApi('ApiError', { ...apiErrorResponse(code).body, message: TOO_LARGE, largestRun });
    return checked.ok ? { message: TOO_LARGE, largestRun: checked.value.largestRun! } : {};
  } catch {
    return {};
  }
}
const SECRETS_UNAVAILABLE = 'Secrets are unavailable: the encryption key is missing or unusable' as NonNullable<
  ApiError['message']
>;
const CANNOT_START = 'The run cannot start in this environment';
type Problems = NonNullable<ApiError['problems']>;
/** Sizing from the load plan names the plan or a run limit; an environment's own limits name neither. */
const fromSizing = (problem: Problems[number]) =>
  (problem.code === 'duration_limit' || problem.code === 'output_limit') &&
  (problem.path === '/loadPlan' || problem.path.startsWith('/budget/'));
/** Only a schema-valid list is echoed: fixed codes, and names that are the workspace's own. */
function cannotStart(error: unknown, code: Code, options: ApiErrorOptions): Partial<ApiError> {
  if (code !== 'invalid_value') return {};
  try {
    const problems = options.runProblems?.(error);
    if (problems === undefined) return {};
    const message = (problems as Problems).every(fromSizing) ? CANNOT_START_AS_PLANNED : CANNOT_START;
    const checked = validateApi('ApiError', { ...apiErrorResponse(code).body, message, problems });
    return checked.ok ? { message, problems: checked.value.problems! } : {};
  } catch {
    return {};
  }
}
function sendFailure(error: unknown, reply: FastifyReply, options: ApiErrorOptions): FastifyReply {
  const code = codeFor(error, options.classify);
  const reason = code === 'conflict' || code === 'protected_dependency' ? reasonFor(error, options.explain) : undefined;
  const failure = apiErrorResponse(code, reason);
  Object.assign(
    failure.body,
    fieldErrors(error, code, options),
    tooLarge(error, code, options),
    noRoom(error, code, options),
    cannotStart(error, code, options),
  );
  if (error instanceof TransferBusy)
    failure.body.message = 'Another large file is being downloaded. Try again shortly' as NonNullable<
      ApiError['message']
    >;
  if (error instanceof PermissionRequired) failure.body.message = permissionMessage(error);
  if (error instanceof SecretsUnavailable) failure.body.message = SECRETS_UNAVAILABLE;
  const detailed = code === 'protected_dependency' || code === 'conflict';
  const result = detailed
    ? { ...failure, body: { ...failure.body, ...dependencies(error) } }
    : { ...failure, body: { ...failure.body, ...allowedOrigin(error, code) } };
  return reply.header('Cache-Control', 'no-store').code(result.status).type('application/json').send(result.body);
}

export interface ApiServerOptions extends ApiErrorOptions {
  /**
   * Which upgrade requests leave ordinary HTTP for the server's `upgrade` listener (decision 102). Absent, Node's
   * own rule: those with a listener attached.
   */
  readonly takesUpgrade?: (request: IncomingMessage) => boolean;
  bodyLimit?: number;
}
/** Constructor-level routing errors bypass setErrorHandler. Product bootstrap must
 * use this factory, then configure compilers/authentication before registering routes.
 * It creates no listener; binding/proxy/session policy remains bootstrap-owned.
 */
export function createApiServer(options: ApiServerOptions = {}): FastifyInstance {
  const bodyLimit = options.bodyLimit ?? 1_048_576;
  if (!Number.isSafeInteger(bodyLimit) || bodyLimit < 1 || bodyLimit > 1_048_576) {
    throw new RangeError('Invalid API body limit');
  }
  const server = Fastify({
    logger: false,
    bodyLimit,
    connectionTimeout: 30_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 5000,
    routerOptions: { maxParamLength: 128 },
    ...(options.takesUpgrade ? { http: { shouldUpgradeCallback: options.takesUpgrade } } : {}),
    frameworkErrors: (error, _request, reply) => sendFailure(error, reply, options),
  });
  server.server.maxConnections = 64;
  server.server.headersTimeout = 5000;
  registerRequestTracing(server);
  // The store tells a request's work from the backend's own: requests leave places free for it.
  server.addHook('onRequest', (_request, _reply, done) => asRequest(done));
  configureApiErrors(server, options);
  return server;
}

/** Register before resource routes. No exception values, request IDs or URLs echo.
 * A 5xx reply may follow a committed mutation: clients must replay its original
 * idempotency intent, never infer that a retryable flag proves no write occurred.
 */
export function configureApiErrors(server: FastifyInstance, options: ApiErrorOptions = {}): void {
  server.setErrorHandler((error, _request, reply) => {
    return sendFailure(error, reply, options);
  });
  server.setNotFoundHandler((_request, reply) => {
    const result = apiErrorResponse('not_found');
    return reply.header('Cache-Control', 'no-store').code(result.status).type('application/json').send(result.body);
  });
}
