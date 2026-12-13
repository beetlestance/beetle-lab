import { dirname, join } from 'node:path';
import type { ProvisionRequest } from '../types.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { check } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { PrivateFiles } from '../src/files.js';
import { readReceipt } from '../src/receipt.js';
import { readManifest, restoreInto } from './backup.js';
import { stat, syncDirectory, upgradeNative } from './files.js';
import type { Operation } from './files.js';
import { acquireLeases, dockerBlockers } from './quiescence.js';
import { archiveUpgradeReceipt, operationDirectory, superseded, writeUpgradeReceipt } from './receipt.js';
import type { FailedStep, UpgradeCause, UpgradeReceipt } from './receipt.js';
import { activatedInApp } from './app-control.js';
import { writeHostRecord } from './host-record.js';

/** What a rollback needs from the running command. */
export interface RollbackSession {
  readonly request: ProvisionRequest;
  readonly directory: string;
  readonly fresh: () => Captured;
  readonly copy: Operation;
}
/** A restore that cannot succeed by running it again as it is: the backup or its copy is wrong. */
class NoWayBack extends ProvisionError {
  constructor(
    readonly reason: Extract<UpgradeCause, 'backup_invalid' | 'restore_mismatch'>,
    cause: unknown,
  ) {
    super('recovery_required', { cause });
  }
}
async function swap(root: string, replaced: string, staging: string): Promise<void> {
  if (await stat(root)) {
    await upgradeNative.rename(root, replaced);
    await syncDirectory(dirname(root));
    await syncDirectory(dirname(replaced));
  }
  await upgradeNative.rename(staging, root);
  await syncDirectory(dirname(root));
  await syncDirectory(dirname(staging));
}
export async function installedReceipt(c: Captured) {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    return await readReceipt(c, files);
  } finally {
    await files.close();
  }
}
const settled = (receipt: UpgradeReceipt, phase: UpgradeReceipt['phase']) => {
  const { failedStep: _step, updatedAt: _at, ...rest } = receipt;
  void _step;
  void _at;
  return { ...rest, phase };
};
async function sealedManifest(directory: string, existing: UpgradeReceipt) {
  try {
    const manifest = await readManifest(directory, existing.backup!);
    if (manifest.installationId !== existing.installationId || manifest.operationId !== existing.operationId)
      throw new ProvisionError('recovery_required');
    return manifest;
  } catch (error) {
    throw new NoWayBack('backup_invalid', error);
  }
}
async function restoreAndSwap(session: RollbackSession, existing: UpgradeReceipt, paths: Record<string, string>) {
  const manifest = await sealedManifest(paths.directory!, existing);
  const c = session.fresh();
  const receipt = await installedReceipt(c);
  if (receipt.installationId !== existing.installationId) throw new ProvisionError('recovery_required');
  const leases = acquireLeases(c, receipt);
  try {
    // Rollback needs stopped containers, not the daemon pin of either generation.
    const blockers = (await dockerBlockers(c, receipt.installationId, '')).filter((item) => item !== 'docker_daemon');
    if (blockers.length) throw new UpgradeBlockedError(blockers);
    if (existing.phase !== 'rolling_back')
      await writeUpgradeReceipt(session.directory, settled(existing, 'rolling_back'));
    try {
      await restoreInto(paths.directory!, manifest, paths.staging!, session.copy);
    } catch (error) {
      // restoreInto removes a copy that differs from the manifest: nothing was swapped.
      if (error instanceof ProvisionError && error.code === 'recovery_required')
        throw new NoWayBack('restore_mismatch', error);
      throw error;
    }
    check(c.context);
    await swap(c.request.root, paths.replaced!, paths.staging!);
  } finally {
    leases.close();
  }
}
/** Completes an interrupted swap from the on-disk state, or restores and swaps afresh. */
async function restore(session: RollbackSession, existing: UpgradeReceipt): Promise<void> {
  const root = session.request.root;
  const directory = operationDirectory(session.directory, existing.operationId);
  const paths = { directory, replaced: join(directory, 'replaced'), staging: join(directory, 'restore.partial') };
  const [present, replaced, staging] = await Promise.all([stat(root), stat(paths.replaced), stat(paths.staging)]);
  const swapping = existing.phase === 'rolling_back' && replaced !== undefined;
  if (swapping && staging && !present) return swap(root, paths.replaced, paths.staging);
  if (swapping && present && !staging) return;
  if (!present || replaced) throw new ProvisionError('recovery_required');
  await restoreAndSwap(session, existing, paths);
}
/**
 * Records a failure with no way back: the receipt keeps the failed step and cause, and the host
 * record tells the backend that serves again. Recovery is fix forward on the host.
 */
export async function recordRecovery(
  session: RollbackSession,
  existing: UpgradeReceipt,
  failedStep: FailedStep,
  cause: UpgradeCause,
): Promise<UpgradeReceipt> {
  const receipt = await writeUpgradeReceipt(session.directory, {
    ...settled(existing, 'recovery_required'),
    ...withHistory(superseded(existing, { cause, failedStep })),
    failedStep,
    cause,
  });
  if (await stat(session.request.root))
    await writeHostRecord(session.request.root, session.directory, receipt, {
      state: 'recovery_required',
      health: receipt.health ?? null,
      cause,
      failedStep,
    });
  return receipt;
}
/** Older receipts have no history; an empty one is not written. */
export const withHistory = (history: UpgradeReceipt['history']) => (history?.length ? { history } : {});
/** After activation, on the host or in the app, the new release has taken new work. */
async function refuseActivated(session: RollbackSession, existing: UpgradeReceipt): Promise<void> {
  if (existing.phase === 'activated' || existing.failedStep === 'activation')
    throw new UpgradeBlockedError(['activated']);
  if (existing.phase !== 'rolling_back' && (await activatedInApp(session.request.root, existing.operationId)))
    throw new UpgradeBlockedError(['activated']);
}
/**
 * A resumed rollback keeps the cause that started it; one run to recover from
 * `recovery_required` is the administrator's, and the failure it recovers from moves to the
 * history.
 */
function causeOf(existing: UpgradeReceipt, requested: UpgradeCause): UpgradeCause {
  return existing.phase === 'rolling_back' ? (existing.cause ?? requested) : requested;
}
/**
 * Pre-activation rollback restores the sealed backup of the whole root all-or-nothing: a
 * verified copy is built beside it and swapped in with two renames recorded under
 * `rolling_back`; a rerun completes an interrupted swap and keeps the recorded cause. Refused
 * after activation, on the host or in the app. A backup that fails its seal or a copy that
 * differs from the manifest records `recovery_required` with failed step `rollback`; any other
 * failure leaves the operation to be rolled back again. The finished receipt is then archived
 * under its operation, after the host record that names it, so the restored release finds no
 * receipt it cannot read; a rerun after a crash before the move completes it.
 */
export async function rollbackOperation(
  session: RollbackSession,
  existing: UpgradeReceipt,
  requested: UpgradeCause,
): Promise<UpgradeReceipt> {
  if (existing.phase === 'rolled_back') {
    await archiveUpgradeReceipt(session.directory, existing);
    return existing;
  }
  await refuseActivated(session, existing);
  const cause = causeOf(existing, requested);
  const { history: _history, ...rest } = existing;
  void _history;
  const marked = { ...rest, ...withHistory(superseded(existing, { cause })), cause };
  try {
    // Before the backup is sealed nothing in the installation has changed.
    if (existing.phase !== 'backing_up') await restore(session, marked);
  } catch (error) {
    if (!(error instanceof NoWayBack)) throw error;
    await recordRecovery(session, marked, 'rollback', error.reason);
    throw error;
  }
  // Written into the restored root, so the backend that serves again can say why.
  await writeHostRecord(session.request.root, session.directory, marked, {
    state: 'rolled_back',
    health: marked.health ?? null,
    cause,
  });
  const done = await writeUpgradeReceipt(session.directory, settled(marked, 'rolled_back'));
  await archiveUpgradeReceipt(session.directory, done);
  return done;
}
