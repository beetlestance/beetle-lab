import type { ClientResult, Offer } from '@beetle/contracts';
import { secretsBody } from '@beetle/contracts/agent-link';
import type { RunnerAttemptIdentity } from '../../../ports/runner.js';
import type { SecretVault } from '../../../ports/secret-vault.js';
import { scopeHeaders } from './identity.js';
import { nativeCall } from './native.js';
import { protocolReply } from './transport.js';
import type { Connection } from './transport.js';

interface Supply {
  readonly connection: Connection;
  readonly identity: RunnerAttemptIdentity;
  readonly secrets: SecretVault;
}
const code = (value: 'secret_unavailable' | 'secrets_refused') =>
  Object.assign(new Error('Run secrets not delivered'), { code: value });

function put(supply: Supply, body: string, signal?: AbortSignal): Promise<ClientResult<null>> {
  const { connection, identity } = supply;
  return connection.credits.run<null>('ordinary', signal, async (original) => {
    const response = await nativeCall(
      {
        origin: connection.origin,
        method: 'PUT',
        path: `/runner/v1/attempts/${encodeURIComponent(identity.attemptId)}/secrets`,
        headers: { authorization: `Bearer ${connection.token}`, ...scopeHeaders(identity) },
        body,
        signal: original.signal,
        responseBytes: 65_536,
      },
      connection.io,
    );
    if (!response.ok) return { ok: false, error: { kind: response.kind } };
    return response.status === 200 ? { ok: true, value: null } : protocolReply(response, identity);
  });
}
/**
 * Decision 088: sends what one offer's stored secrets hold now to the agent that owns the attempt. A secret that can no
 * longer be given is named instead, and the agent fails the run rather than waiting for it.
 */
export async function supplySecrets(supply: Supply, offer: Offer, signal?: AbortSignal): Promise<'ready' | 'later'> {
  const { values, missing } = await supply.secrets.forOffer(offer);
  if (!values.length && !missing.length) return 'ready';
  if (missing.length) {
    const line = { component: 'backend', event: 'secret_unavailable', attemptId: supply.identity.attemptId, missing };
    process.stderr.write(`${JSON.stringify(line)}\n`);
  }
  const reply = await put(supply, secretsBody({ secrets: values, missing }), signal);
  if (reply.ok) return 'ready';
  const status = 'status' in reply.error ? reply.error.status : undefined;
  if (['transport', 'timeout', 'cancelled'].includes(reply.error.kind) || status === 503) return 'later';
  throw code(status === 404 ? 'secrets_refused' : 'secret_unavailable');
}
