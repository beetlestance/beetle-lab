import { encodeJson, validate, validatePrimitive } from '@beetle/contracts';
import type { CapacityPolicyChange, CapacityPolicyReply, ClientResult } from '@beetle/contracts';
import { nativeCall } from './native.js';
import type { Connection } from './transport.js';

const authority = (value: string) =>
  typeof value === 'string' && value === value.toLowerCase() && validatePrimitive('uuid', value).ok;

/**
 * PUT /runner/v1/capacity-policy. Unscoped like capabilities but bound to the journal authority
 * the backend last observed; the reply must carry the receipt for this exact request.
 */
export function requestCapacityPolicy(
  connection: Connection,
  journalAuthority: string,
  change: CapacityPolicyChange,
  signal?: AbortSignal,
): Promise<ClientResult<CapacityPolicyReply>> {
  return connection.credits.run<CapacityPolicyReply>('ordinary', signal, async (original) => {
    const checked = validate('CapacityPolicyChange', JSON.parse(encodeJson(change, 4096)) as unknown);
    if (!checked.ok || !authority(journalAuthority)) return { ok: false, error: { kind: 'request' } };
    const response = await nativeCall(
      {
        origin: connection.origin,
        method: 'PUT',
        path: '/runner/v1/capacity-policy',
        headers: { authorization: `Bearer ${connection.token}`, 'x-beetle-journal-authority': journalAuthority },
        body: encodeJson(checked.value, 4096),
        signal: original.signal,
        responseBytes: 65_536,
      },
      connection.io,
    );
    if (!response.ok) return { ok: false, error: { kind: response.kind } };
    if (response.status !== 200) return { ok: false, error: { kind: 'response', status: response.status } };
    const reply = validate('CapacityPolicyReply', response.value);
    if (!reply.ok || reply.value.receipt.requestId !== checked.value.requestId)
      return { ok: false, error: { kind: 'response', status: response.status } };
    return reply;
  });
}
