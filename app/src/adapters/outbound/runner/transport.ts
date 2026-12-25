import { bodyFor } from './request-body.js';
import { validate } from '@beetle/contracts';
import type { ClientResult, ProtocolName, ProtocolTypes, RunnerTransport } from '@beetle/contracts';
import type { RunnerAttemptIdentity } from '../../../ports/runner.js';
import type { KeptConnection } from './kept.js';
import type { CallCredits } from './lifetime.js';
import { matchesReply, scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import type { NativeIo, NativeResult } from './native.js';

type Call = Parameters<RunnerTransport['json']>[0];
export interface Connection {
  readonly origin: URL;
  readonly token: string;
  readonly installationId: string;
  readonly credits: CallCredits;
  readonly io: NativeIo;
  /** Remote agents only. */
  readonly kept?: KeptConnection | undefined;
}

/** The reads repeated for as long as an agent is connected, and while one of its attempts runs. */
const POLLED: ReadonlySet<ProtocolName> = new Set(['Capabilities', 'AttemptSnapshot']);

function expectedStatus(status: number, successStatus: number): boolean {
  return status === successStatus || (status >= 400 && status <= 599);
}

function reply<N extends ProtocolName>(
  call: Call & { response: N },
  response: NativeResult,
  connection: Connection,
  identity?: RunnerAttemptIdentity,
): ClientResult<ProtocolTypes[N]> {
  if (!response.ok) return { ok: false, error: { kind: response.kind } };
  const status = response.status;
  // Redirects and unexpected success statuses can never become protocol replies.
  if (!expectedStatus(status, call.successStatus)) {
    return { ok: false, error: { kind: 'response', status } };
  }
  if (status !== call.successStatus) return protocolReply(response, identity);
  const checked = validate(call.response, response.value);
  if (!checked.ok) return { ok: false, error: { kind: 'response', status, issues: checked.issues } };
  if (identity && !matchesReply(checked.value, identity)) return { ok: false, error: { kind: 'response', status } };
  if (call.response === 'Capabilities') {
    const capabilities = checked.value as ProtocolTypes['Capabilities'];
    if (capabilities.observation.installationId !== connection.installationId) {
      return { ok: false, error: { kind: 'response', status } };
    }
  }
  return checked;
}

export function protocolReply(
  response: Extract<NativeResult, { ok: true }>,
  identity?: RunnerAttemptIdentity,
): ClientResult<never> {
  const checked = validate('ProtocolError', response.value);
  if (!checked.ok || !identity || !matchesReply(checked.value, identity)) {
    return { ok: false, error: { kind: 'response', status: response.status } };
  }
  return { ok: false, error: { kind: 'protocol', status: response.status, protocol: checked.value } };
}

export function createTransport(connection: Connection, identity?: RunnerAttemptIdentity): RunnerTransport {
  return {
    json: (call) =>
      connection.credits.run(
        call.request === 'Offer' || call.request === 'StandaloneExportAssignment' ? 'offer' : 'ordinary',
        call.signal,
        async (original) => {
          const body = bodyFor(call, identity);
          if (!body.ok) return body;
          const response = await nativeCall(
            {
              origin: connection.origin,
              method: call.method,
              path: call.path,
              headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
              body: body.value,
              signal: original.signal,
              responseBytes: 1_048_576,
              // The connection itself is only given to a GET (native.ts).
              ...(POLLED.has(call.response) ? { kept: connection.kept } : {}),
            },
            connection.io,
          );
          return reply(call, response, connection, identity);
        },
      ),
  };
}
