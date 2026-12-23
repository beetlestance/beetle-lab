import { INPUT_PIECE_BYTES, inputReply } from '@beetle/contracts/agent-link';
import type { MissingInput } from '@beetle/contracts/agent-link';
import type { ClientResult, Offer } from '@beetle/contracts';
import type { RunnerAttemptIdentity, RunnerInputSource } from '../../../ports/runner.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import { protocolReply } from './transport.js';
import type { Connection } from './transport.js';

/** No new piece is started after this, so the agent's events and cancellations wait for one piece at most. */
const TURN_MS = 5000;
interface Supply {
  readonly connection: Connection;
  readonly identity: RunnerAttemptIdentity;
  readonly inputs: RunnerInputSource;
}
/** The agent cannot be reached; anything it answers instead holds the attempt back with a log line. */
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
const statusOf = (result: ClientResult<unknown>): number | undefined =>
  !result.ok && 'status' in result.error ? result.error.status : undefined;
/** The code is what the backend's `agent_item_refused` line shows. */
function refused(code: 'agent_disk_full' | 'input_refused'): Error {
  return Object.assign(new Error('Agent refused run inputs'), { code });
}

/** Decision 078: brings a run's inputs to a remote agent, which has neither the backend's disk nor its store. */
export async function supplyInputs(supply: Supply, offer: Offer, signal?: AbortSignal): Promise<'ready' | 'later'> {
  const { inputs, identity } = supply;
  if (inputs.waiting(identity.attemptId)) return 'later';
  const list = offer.inputs.map(({ id, sha256, bytes }) => ({ id, sha256, bytes }));
  const body = JSON.stringify({ inputs: list });
  const reply = await request(
    supply,
    { method: 'POST', path: '', body, kind: 'ordinary' },
    (value) => inputReply(value, list),
    signal,
  );
  if (!reply.ok) {
    if (unreachable(reply) || statusOf(reply) === 503) return 'later';
    throw refused(statusOf(reply) === 429 ? 'agent_disk_full' : 'input_refused');
  }
  const { missing, busy } = reply.value;
  if (missing.length === 0) {
    inputs.resume(identity.attemptId);
    return 'ready';
  }
  if (busy) {
    inputs.hold(identity.attemptId);
    return 'later';
  }
  const leave = inputs.enter();
  if (!leave) return 'later';
  try {
    return await send(supply, offer, missing, signal);
  } finally {
    leave();
  }
}
async function send(supply: Supply, offer: Offer, missing: readonly MissingInput[], signal?: AbortSignal) {
  const until = performance.now() + TURN_MS;
  for (const { at, offset } of missing) {
    if (signal?.aborted || performance.now() > until) return 'later';
    const bytes = await supply.inputs.read(supply.identity, offer.inputs[at]!, signal);
    if (bytes === 'busy') return 'later';
    if (bytes === 'unreadable') return 'ready';
    if (!(await sendFile(supply, { at, offset, bytes, until }, signal))) return 'later';
  }
  return 'ready';
}
/** False: call again; the agent then says how much of the file it has. */
async function sendFile(
  supply: Supply,
  file: MissingInput & { bytes: Uint8Array; until: number },
  signal?: AbortSignal,
): Promise<boolean> {
  const { inputs, identity } = supply;
  let next = file.offset;
  do {
    if (signal?.aborted || performance.now() > file.until) return false;
    const body = file.bytes.subarray(next, next + INPUT_PIECE_BYTES);
    const path = `/${file.at}/${next}`;
    const result = await request(supply, { method: 'PUT', path, body, kind: 'input' }, () => undefined, signal);
    if (!result.ok) {
      // 503: the agent is closing, or still has the end of a cut piece in hand.
      if (!unreachable(result) && statusOf(result) !== 503)
        throw refused(statusOf(result) === 429 ? 'agent_disk_full' : 'input_refused');
      inputs.hold(identity.attemptId);
      return false;
    }
    inputs.resume(identity.attemptId);
    next += body.byteLength;
  } while (next < file.bytes.byteLength);
  return true;
}
