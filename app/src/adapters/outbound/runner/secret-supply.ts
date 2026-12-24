import type { ClientResult, Offer } from '@beetle/contracts';
import { secretsBody } from '@beetle/contracts/agent-link';
import type { RunSecretsBody } from '@beetle/contracts/agent-link';
import type { RunnerAttemptIdentity, SecretDelivery } from '../../../ports/runner.js';
import type { SecretVault } from '../../../ports/secret-vault.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import { protocolReply } from './transport.js';
import type { Connection } from './transport.js';

/** Attempts whose delivery is remembered; the oldest gives way, and is sent again. */
const REMEMBERED = 128;
interface Supply {
  readonly connection: Connection;
  readonly identity: RunnerAttemptIdentity;
  readonly secrets: SecretVault;
  /** What the agent was last given, by attempt: the vault's mark, never a value. */
  readonly sent: Map<string, string>;
}
/**
 * The agent answers these however often it is asked. Only its own protocol error counts: a proxy or tunnel on the way
 * can answer with any status once, and that is retried with a backoff like every other failure.
 */
const REFUSALS = [400, 404, 409, 413, 422];

function call(supply: Supply, method: 'GET' | 'PUT', body: string | undefined, signal?: AbortSignal) {
  const { connection, identity } = supply;
  return connection.credits.run<unknown>('ordinary', signal, async (original) => {
    const response = await nativeCall(
      {
        origin: connection.origin,
        method,
        path: `/runner/v1/attempts/${encodeURIComponent(identity.attemptId)}/secrets`,
        headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
        body,
        signal: original.signal,
        responseBytes: 65_536,
      },
      connection.io,
    );
    if (!response.ok) return { ok: false, error: { kind: response.kind } };
    return response.status === 200 ? { ok: true, value: response.value } : protocolReply(response, identity);
  });
}
type Failure = Extract<ClientResult<unknown>, { ok: false }>['error'];
function failed(error: Failure): 'later' | 'refused' {
  const status = 'status' in error ? error.status : undefined;
  if (['transport', 'timeout', 'cancelled'].includes(error.kind) || status === 503) return 'later';
  if (error.kind === 'protocol' && status !== undefined && REFUSALS.includes(status)) return 'refused';
  throw Object.assign(new Error('Run secrets not delivered'), { code: 'secret_unavailable' });
}
function report(supply: Supply, event: string, detail: object): void {
  const line = { component: 'backend', event, attemptId: supply.identity.attemptId, ...detail };
  process.stderr.write(`${JSON.stringify(line)}\n`);
}
async function put(supply: Supply, body: RunSecretsBody, signal?: AbortSignal): Promise<'ready' | 'later' | 'refused'> {
  const reply = await call(supply, 'PUT', secretsBody(body), signal);
  return reply.ok ? 'ready' : failed(reply.error);
}
/** An agent that restarted no longer has what it was given. */
async function stillHeld(supply: Supply, signal?: AbortSignal): Promise<boolean | 'later'> {
  const reply = await call(supply, 'GET', undefined, signal);
  if (reply.ok) return (reply.value as { held?: unknown } | null)?.held === true;
  return failed(reply.error) === 'later' ? 'later' : false;
}
/**
 * An agent that will not take the values is told only that they are missing, which fails the run at setup. `refused`
 * when it will not take that either.
 */
async function give(supply: Supply, offer: Offer, signal?: AbortSignal): Promise<SecretDelivery> {
  const { values, missing } = await supply.secrets.forOffer(offer);
  if (missing.length) report(supply, 'secret_unavailable', { missing });
  const given = await put(supply, { secrets: values, missing }, signal);
  if (given !== 'refused') return given;
  report(supply, 'secrets_refused', {});
  if (!values.length) return given;
  return put(supply, { secrets: [], missing: [...missing, ...values.map((value) => value.name)] }, signal);
}
/**
 * Decision 088: sends what one offer's stored secrets hold now to the agent that owns the attempt. While the agent
 * still has them and none was changed or deleted since, nothing is decrypted or sent again.
 */
export async function supplySecrets(supply: Supply, offer: Offer, signal?: AbortSignal): Promise<SecretDelivery> {
  const mark = await supply.secrets.mark(offer);
  if (mark === null) return 'ready';
  const { sent, identity } = supply;
  if (sent.get(identity.attemptId) === mark) {
    const held = await stillHeld(supply, signal);
    if (held !== false) return held === 'later' ? 'later' : 'ready';
  }
  const delivery = await give(supply, offer, signal);
  if (delivery === 'ready') {
    if (sent.size >= REMEMBERED) sent.delete(sent.keys().next().value!);
    sent.set(identity.attemptId, mark);
  }
  return delivery;
}
