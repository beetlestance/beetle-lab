import { join } from 'node:path';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { assertStoreMoveSettled, moveArtefactStore, projectArtefactMoveFact } from '../store-move/index.js';
import type { StoreMoveArguments } from '../store-move/index.js';
import type { ComposeGate } from './gate.js';

/** The artefact move's record lives in the home's `store-move/`, outside the root (decision 049). */
const directory = (home: string) => join(home, 'store-move');

/**
 * Ordinary setup, upgrade and origin: an artefact move that has not switched is
 * `store_move_required`; otherwise its fact is reprojected into `data/backend`.
 */
export async function settleStoreMove(home: string): Promise<void> {
  await assertStoreMoveSettled(directory(home));
  await projectArtefactMoveFact(directory(home), join(home, 'data', 'backend'));
}
/** `setup store move artefacts --to external|local --operation-id <uuid>` under the configuration gate. */
export async function moveStore(input: {
  home: string;
  gate: ComposeGate;
  request: ProvisionRequest;
  context: ProvisionContext;
  move: StoreMoveArguments;
}) {
  const result = await moveArtefactStore(
    {
      request: input.request,
      to: input.move.to,
      operationId: input.move.operationId,
      settings: input.context.stores ?? null,
      recordDirectory: directory(input.home),
      upgradeDirectory: join(input.home, 'upgrade'),
    },
    input.context,
  );
  input.gate.matchInstallation(result.installationId);
  return result;
}
