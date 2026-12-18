import { captureStoppedRange, STOPPED_RANGE_REPLY_BYTES } from '@beetle/contracts/stopped-archive';
import type { ArchiveLane } from '@beetle/contracts/stopped-archive';
import type { ClientResult } from '@beetle/contracts';
import type { RunnerAttemptIdentity } from '../../../ports/runner.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import { errorReply } from './source-replies.js';
import type { Connection } from './transport.js';

/** One range of a held stopped extent, on the installation connection and its source credits. */
export function stoppedArchiveRange(
  connection: Connection,
  identity: RunnerAttemptIdentity,
  request: { lane: ArchiveLane; offset: number; length: number },
  signal?: AbortSignal,
): Promise<ClientResult<Uint8Array>> {
  return connection.credits.run<Uint8Array>('source', signal, async (original) => {
    if (identity.generation !== 1) return { ok: false, error: { kind: 'request' } };
    const query = `lane=${request.lane}&offset=${request.offset}&length=${request.length}`;
    const response = await nativeCall(
      {
        origin: connection.origin,
        method: 'GET',
        path: `/runner/v1/attempts/${encodeURIComponent(identity.attemptId)}/source/stopped-archive?${query}`,
        headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
        body: undefined,
        signal: original.signal,
        responseBytes: STOPPED_RANGE_REPLY_BYTES,
      },
      connection.io,
    );
    if (!response.ok) return { ok: false, error: { kind: response.kind } };
    if (response.status !== 200) return errorReply(response, identity);
    try {
      return { ok: true, value: captureStoppedRange(response.value, request) };
    } catch {
      return { ok: false, error: { kind: 'response', status: response.status } };
    }
  });
}
