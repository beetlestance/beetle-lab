import { encodeJson } from '@beetle/contracts';
import {
  captureOutputRetirementRequest,
  captureOutputRetirementReply,
  OUTPUT_RETIREMENT_REQUEST_BYTES,
  OUTPUT_RETIREMENT_REPLY_BYTES,
} from '@beetle/contracts/output-retirement';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AgentHttpOptions } from './types.js';
import { AgentHttpError } from './types.js';
import { RetirementPipelineError } from '../retirement-pipeline/index.js';
import { JournalError } from '../journal/index.js';
import { retirementDigest } from '../retirement-values/index.js';
import { bodyMatches } from './auth.js';
import type { RequestIdentity } from './request-identity.js';
import type { RequestWork } from './work.js';
const path = '/runner/v1/attempts/:attemptId/output-retirement';
export function retirementRoute(request: FastifyRequest): boolean {
  return request.method === 'POST' && request.routeOptions.url === path;
}
function failure(error: unknown): unknown {
  if (error instanceof AgentHttpError || error instanceof JournalError) return error;
  if (error instanceof RetirementPipelineError) {
    if (error.reason === 'invalid_input') return new AgentHttpError(400, 'invalid_protocol');
    if (error.reason === 'conflict') return new AgentHttpError(409, 'conflicting_digest');
    if (error.reason === 'capacity') return new AgentHttpError(429, 'budget_unavailable', 'transport');
  }
  return new AgentHttpError(503, 'execution_lost', 'transport');
}
/** Fixed words only: an error's class and its own code or reason, never message text or paths. */
function word(value: unknown, pattern: RegExp): string {
  return typeof value === 'string' && pattern.test(value) ? value : 'unknown';
}
function errorFacts(error: unknown): { error: string; code: string; stage?: string } {
  if (!(error instanceof Error)) return { error: 'unknown', code: 'unknown' };
  const own = (key: string) => Object.getOwnPropertyDescriptor(error, key)?.value as unknown;
  const name = Object.getPrototypeOf(error)?.constructor?.name as unknown;
  const facts = { error: word(name, /^[A-Za-z]{1,64}$/), code: word(own('code') ?? own('reason'), /^[a-z_]{1,64}$/) };
  const stage = own('stage');
  return stage === undefined ? facts : { ...facts, stage: word(stage, /^[a-z_]{1,64}$/) };
}
/**
 * The backend retries a `retry: transport` refusal without telling anyone, so every failed tick
 * names its cause here; a release or deletion that never completes is then diagnosable.
 */
function reportFailure(attemptId: string | undefined, error: unknown, mapped: unknown): void {
  try {
    const status = mapped instanceof AgentHttpError ? mapped.status : undefined;
    const line = { component: 'agent', event: 'retirement_failed', attemptId, ...errorFacts(error), status };
    process.stderr.write(`${JSON.stringify(line)}\n`);
  } catch {
    /* Diagnostics never change the reply. */
  }
}
export function registerRetirement(
  server: FastifyInstance,
  options: { cleanup: AgentHttpOptions['cleanup']; identity: RequestIdentity; operations: RequestWork },
): void {
  server.post(path, { bodyLimit: OUTPUT_RETIREMENT_REQUEST_BYTES }, async (request, reply) => {
    const scope = options.identity.key(request);
    let body: ReturnType<typeof captureOutputRetirementRequest>;
    try {
      body = captureOutputRetirementRequest(request.body);
    } catch {
      throw new AgentHttpError(400, 'invalid_protocol');
    }
    bodyMatches(scope, scope.attemptId, body);
    if (body.journalAuthority !== options.identity.journalAuthority)
      throw new AgentHttpError(409, 'conflicting_digest');
    const cleanup = options.cleanup;
    if (!cleanup) throw new AgentHttpError(503, 'execution_lost', 'transport');
    let result: unknown;
    try {
      result = await options.operations.source(request, async (operation) => {
        const work = cleanup.tick(body, operation);
        try {
          return await work.result;
        } finally {
          await work.settled;
        }
      });
    } catch (error) {
      const mapped = failure(error);
      reportFailure(scope.attemptId, error, mapped);
      throw mapped;
    }
    try {
      const value = captureOutputRetirementReply(result, body, retirementDigest);
      const text = encodeJson(value, OUTPUT_RETIREMENT_REPLY_BYTES);
      reply
        .code(200)
        .type('application/json; charset=utf-8')
        .serializer(() => text)
        .send(value);
    } catch {
      throw new AgentHttpError(500, 'invalid_protocol');
    }
    return reply;
  });
}
