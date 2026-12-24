import type { Offer } from '@beetle/contracts';
import type { Run } from '@beetle/contracts/api';
import { audit } from './access/common.js';
import { actingCaller } from './access/attribution.js';
import type { SqlConnection } from './connection.js';

/**
 * Which runs used which stored secrets, written with the run so that it outlives the secret. Names only.
 */
export function auditSecretUse(db: SqlConnection, run: Run, offer: Offer): void {
  const used = (offer.secretReferences ?? []).filter((reference) => reference.provider === 'lab');
  if (!used.length) return;
  const caller = actingCaller();
  audit(
    db,
    { kind: caller ? caller.kind : 'system', id: caller?.id ?? null, name: null, via: 'session' },
    {
      action: 'useSecrets',
      targetKind: 'run',
      targetId: run.id,
      workspaceId: run.scope.workspaceId,
      detail: `Used secrets ${used.map((reference) => reference.name).join(', ')}`,
    },
    run.requestedAt,
  );
}
