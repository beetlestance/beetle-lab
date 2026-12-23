import { missingInputs } from '@beetle/contracts/agent-link';
import type { ClientResult, Offer } from '@beetle/contracts';
import type { RunnerAttemptIdentity, RunnerInputSource } from '../../../ports/runner.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import { protocolReply } from './transport.js';
import type { Connection } from './transport.js';

/** No new file is started after this, so the agent's events and cancellations wait for one file at most. */
const TURN_MS = 5000;
interface Supply {
  readonly connection: Connection;
  readonly identity: RunnerAttemptIdentity;
  readonly inputs: RunnerInputSource;
}
/** The agent cannot be reached or is full; anything else it answers holds the attempt back with a log line. */
function unreachable(result: ClientResult<unknown>): boolean {
  return !result.ok && ['transport', 'timeout', 'cancelled'].includes(result.error.kind);
}
function request<T>(
  supply: Supply,
  call: { method: 'POST' | 'PUT'; path: string; body: string | Uint8Array; kind: 'ordinary' | 'input' },
  read: (value: unknown) => T,
  signal?: AbortSignal,
): Promise<ClientResult<T>> {
  const { connection, identity } = supply;
  return connection.credits.run<T>(call.kind, signal, async (original) => {
    const response = await nativeCall(
      {
        origin: connection.origin,
        method: call.method,
        path: `/runner/v1/attempts/${encodeURIComponent(identity.attemptId)}/inputs${call.path}`,
        headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
        body: call.body,
        signal: original.signal,
        responseBytes: 65_536,
      },
      connection.io,
    );
    if (!response.ok) return { ok: false, error: { kind: response.kind } };
    if (response.status !== 200) return protocolReply(response, identity);
    try {
      return { ok: true, value: read(response.value) };
    } catch {
      return { ok: false, error: { kind: 'response', status: response.status } };
    }
  });
}
function refused(result: Extract<ClientResult<unknown>, { ok: false }>): Error {
  const status = 'status' in result.error ? String(result.error.status) : result.error.kind;
  return new Error(`Agent refused run inputs: ${status}`);
}

/** Decision 078: brings a run's inputs to a remote agent, which has neither the backend's disk nor its store. */
export async function supplyInputs(supply: Supply, offer: Offer, signal?: AbortSignal): Promise<'ready' | 'later'> {
  const list = offer.inputs.map(({ id, sha256, bytes }) => ({ id, sha256, bytes }));
  const body = JSON.stringify({ inputs: list });
  const reply = await request(
    supply,
    { method: 'POST', path: '', body, kind: 'ordinary' },
    (value) => missingInputs(value, list.length),
    signal,
  );
  if (!reply.ok) {
    if (unreachable(reply)) return 'later';
    throw refused(reply);
  }
  if (reply.value.length === 0) return 'ready';
  const leave = supply.inputs.enter();
  if (!leave) return 'later';
  try {
    return await send(supply, offer, reply.value, signal);
  } finally {
    leave();
  }
}
async function send(supply: Supply, offer: Offer, missing: readonly number[], signal?: AbortSignal) {
  const started = performance.now();
  for (const at of missing) {
    if (signal?.aborted || performance.now() - started > TURN_MS) return 'later';
    const bytes = await supply.inputs.read(supply.identity, offer.inputs[at]!, signal);
    if (bytes === 'busy') return 'later';
    if (bytes === 'unreadable') return 'ready';
    const sent = await request(
      supply,
      { method: 'PUT', path: `/${at}`, body: bytes, kind: 'input' },
      () => undefined,
      signal,
    );
    if (sent.ok) continue;
    if (unreachable(sent)) return 'later';
    throw refused(sent);
  }
  return 'ready';
}
