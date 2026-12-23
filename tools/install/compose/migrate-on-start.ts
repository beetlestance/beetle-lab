import { ProvisionError, UpgradeBlockedError } from '../types.js';
import type { UpgradeAction } from '../upgrade/index.js';
import { RolledBackError, restoreHint } from './previous.js';

/**
 * Decision 071: the operator changes the image tags and starts Compose; the new version migrates
 * on start instead of stopping with `upgrade_required`. Compose has already stopped and removed
 * the old backend and agent before it starts setup (it recreates every changed service first),
 * so the upgrade's preconditions hold as for `setup upgrade`: the same backup, numbered steps,
 * candidate health check and automatic rollback run, then activation. A last upgrade that was
 * rolled back is never retried on its own: the operator runs `setup upgrade`, or names that operation in
 * `BEETLE_RETRY_UPGRADE`. Each try is a new operation, so a setting left in place never starts a second one.
 */
export const MIGRATE = Symbol('migrate-on-start');

/** Turns an `upgrade_required` refusal into the migrate signal; every other refusal stands. */
export const migrateOnStartOr =
  (retry: string | undefined) =>
  (error: unknown): typeof MIGRATE => {
    if (error instanceof RolledBackError && (!retry || retry !== error.operationId)) throw error;
    if (error instanceof ProvisionError && error.code === 'upgrade_required') return MIGRATE;
    throw error;
  };

type Run = (action: UpgradeAction) => Promise<{ status: string; installationId: string | null; operationId?: string }>;

/** Prepare, then activate. A prepare that ends anywhere but `awaiting_activation` stops setup. */
export async function migrateOnStart(run: Run) {
  process.stderr.write(
    'Images moved: migrating this installation to the new release (backup, migrate, health check).\n',
  );
  const prepared = await run('prepare').catch((error: unknown) => {
    // The previous release is already stopped: it has to finish or drain its work first.
    if (error instanceof UpgradeBlockedError) process.stderr.write(`Nothing was changed. ${restoreHint}`);
    throw error;
  });
  if (prepared.status === 'rolled_back') {
    process.stdout.write(JSON.stringify(prepared) + '\n');
    throw new RolledBackError(new Error('migrate on start rolled back'), prepared.operationId);
  }
  if (prepared.status !== 'awaiting_activation') {
    process.stdout.write(JSON.stringify(prepared) + '\n');
    throw new ProvisionError('recovery_required');
  }
  const activated = await run('activate');
  if (activated.status !== 'activated') {
    process.stdout.write(JSON.stringify(activated) + '\n');
    throw new ProvisionError('recovery_required');
  }
  process.stderr.write('Migrated; starting the new release.\n');
  return { ...activated, status: 'upgraded' };
}
