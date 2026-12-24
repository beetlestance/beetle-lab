import type { Offer } from '@beetle/contracts';
import type { Run } from '@beetle/contracts/api';
import { audit } from './access/common.js';
import { actingActor } from './access/attribution.js';
import type { SqlConnection } from './connection.js';

/**
 * Which runs used which stored secrets, written with the run so that it outlives the secret. Names only, one row each:
 * a row's detail is bounded, so a joined list would leave some out.
 */
export function auditSecretUse(db: SqlConnection, run: Run, offer: Offer): void {
  const used = (offer.secretReferences ?? []).filter((reference) => reference.provider === 'lab');
  if (!used.length) return;
  const actor = actingActor(db);
  for (const { name } of used)
    audit(
      db,
      actor,
      {
        action: 'useSecrets',
        targetKind: 'run',
        targetId: run.id,
        workspaceId: run.scope.workspaceId,
        detail: `Used secret ${name}`,
      },
      run.requestedAt,
    );
}
