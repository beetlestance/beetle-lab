import { join } from 'node:path';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { assertStoreMoveSettled, moveArtefactStore, projectArtefactMoveFact } from '../store-move/index.js';
import type { StoreMoveArguments } from '../store-move/index.js';
import { assertMetadataMoveSettled } from '../store-move/metadata-record.js';
import { moveMetadataStore } from '../store-move/metadata.js';
import { reportMetadataStore } from './metadata.js';
import type { ComposeGate } from './gate.js';

/** The store moves' records live in the home's `store-move/`, outside the root (decision 049, plan P6). */
const directory = (home: string) => join(home, 'store-move');

/**
 * Ordinary setup, upgrade and origin: a store move that has not switched is
 * `store_move_required`; otherwise the artefact fact is reprojected into `data/backend`. A move
 * runs only while the other store's move is settled; its own record is its move's to resume.
 */
export async function settleStoreMove(home: string, moving?: StoreMoveArguments['store']): Promise<void> {
  if (moving !== 'artefacts') await assertStoreMoveSettled(directory(home));
  if (moving !== 'metadata') await assertMetadataMoveSettled(directory(home));
  if (moving === undefined) await projectArtefactMoveFact(directory(home), join(home, 'data', 'backend'));
}
/** `setup store move artefacts|metadata --to external|local --operation-id <uuid>` under the configuration gate. */
export async function moveStore(input: {
  home: string;
  gate: ComposeGate;
  request: ProvisionRequest;
  context: ProvisionContext;
  move: StoreMoveArguments;
}) {
  const common = {
    request: input.request,
    to: input.move.to,
    operationId: input.move.operationId,
    recordDirectory: directory(input.home),
    upgradeDirectory: join(input.home, 'upgrade'),
  };
  if (input.move.store === 'metadata') {
    const moved = await moveMetadataStore({ ...common, metadata: input.context.metadata ?? null }, input.context);
    input.gate.matchInstallation(moved.installationId);
    reportMetadataStore(moved.metadataStore);
    return moved;
  }
  const result = await moveArtefactStore({ ...common, settings: input.context.stores ?? null }, input.context);
  input.gate.matchInstallation(result.installationId);
  return result;
}
