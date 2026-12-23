import { join } from 'node:path';
import { ProvisionError } from '../types.js';
import { readLastUpgrade } from '../upgrade/host-record.js';

/**
 * After a rollback the installation is pinned to the previous release's images again, but the
 * Compose file in the directory names the new release. Setup cannot start the previous release
 * itself: the installation pins only the agent and engine images (never the backend or
 * frontend), a release file names its images by digest (which cannot be retagged), and
 * containers started outside Compose would fight its names and lifecycle. The previous
 * release's own Compose file, kept by the upgrade guide, selects exactly the pinned images.
 */
export const RESTORE_PREVIOUS = 'docker compose -f docker-compose.previous.yml up -d --no-build';
export const restoreHint = `Start the previous release with its own Compose file: \`${RESTORE_PREVIOUS}\` (see the upgrade guide).\n`;
/** `upgrade_required` while the last operation was rolled back: the previous release is the way back. */
export class RolledBackError extends ProvisionError {
  constructor(
    cause: unknown,
    readonly operationId: string | undefined,
  ) {
    super('upgrade_required', { cause });
  }
}
/** Setup's environment, for orchestrators that have no way to run a command: the rolled-back operation to retry. */
export const RETRY_VARIABLE = 'BEETLE_RETRY_UPGRADE';
export const rolledBackHint = ({ operationId }: RolledBackError): string =>
  `The last upgrade was rolled back. ${restoreHint}To try again, ${operationId ? `start setup with ${RETRY_VARIABLE}=${operationId}, or ` : ''}run \`docker compose run --rm setup upgrade\`.\n`;
/** The command that starts the previous release, on every result that reports `rolled_back`. */
export function withRestore<T extends { readonly status: string }>(result: T): T | (T & { restore: string }) {
  return result.status === 'rolled_back' ? { ...result, restore: RESTORE_PREVIOUS } : result;
}
/** Ordinary setup refused with `upgrade_required`: names the way back when the last upgrade was rolled back. */
export async function explainUpgradeRequired(home: string, root: string, error: unknown): Promise<never> {
  if (!(error instanceof ProvisionError) || error.code !== 'upgrade_required') throw error;
  const receipt = await readLastUpgrade(join(home, 'upgrade'), root).catch(() => undefined);
  throw receipt?.phase === 'rolled_back' ? new RolledBackError(error, receipt.operationId) : error;
}
