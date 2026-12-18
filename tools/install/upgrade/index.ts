import { randomUUID } from 'node:crypto';
import { isAbsolute, normalize, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { capture } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import type { ImagePins } from '../src/selection.js';
import { releaseIdentity } from '../src/release.js';
import { prepareUpgrade, readInstalled } from './apply.js';
import type { Installed } from './apply.js';
import { defaultBackupLimits } from './backup.js';
import type { BackupLimits } from './backup.js';
import { privateDirectory } from './files.js';
import type { Operation } from './files.js';
import { acquireLeases } from './quiescence.js';
import { superseded, terminal, writeUpgradeReceipt } from './receipt.js';
import { publishSelector } from './steps.js';
import { activatedInApp } from './app-control.js';
import { readHostRecord, readLastUpgrade, writeHostRecord } from './host-record.js';
import { healthStep } from './check.js';
import type { CandidateFactory } from './check.js';
import type { HealthTiming, UpgradeHealth } from './health.js';
import { installedReceipt, recordRecovery, rollbackOperation, withHistory } from './rollback.js';
import type { RollbackSession } from './rollback.js';
import { originChangePending } from '../origin/records.js';
import type { MetadataPath, UpgradeReceipt } from './receipt.js';
import type { S3Seam } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { MetadataStepSeam } from './metadata-schema.js';
export { UpgradeBlockedError } from '../types.js';
export type { UpgradeReceipt, UpgradePhase } from './receipt.js';
export type { CandidateFactory, CandidateOperation } from './check.js';
export type { CandidateStack, HealthTiming, ProbeRound, RunningCandidate } from './health.js';

export type UpgradeAction = 'prepare' | 'status' | 'activate' | 'rollback';
export interface UpgradeInput {
  readonly request: ProvisionRequest;
  readonly action: UpgradeAction;
  /** Private directory outside the installation root on the same filesystem. */
  readonly upgradeDirectory: string;
  readonly extras?: readonly { readonly name: string; readonly path: string }[];
  readonly limits?: BackupLimits;
  /** Origin-change records; a pending origin change blocks a new upgrade. */
  readonly originDirectory?: string;
  /** Starts the candidate stack for the health check; `prepare` refuses without one. */
  readonly candidate?: CandidateFactory;
  readonly healthTiming?: HealthTiming;
  /** Private S3 fault seam for the store preflight in tests; production passes none. */
  readonly storeSeam?: S3Seam;
  /** Private fault seam for the PostgreSQL metadata step in tests (plan P7). */
  readonly metadataSeam?: MetadataStepSeam;
}
/** `context.deadline` bounds the whole operation; each configuration step still gets at most 30 s. */
export interface UpgradeResult {
  readonly installationId: string | null;
  readonly status: 'none' | 'unchanged' | UpgradeReceipt['phase'];
  readonly operationId?: string;
  readonly from?: ImagePins;
  readonly to?: ImagePins;
  /**
   * Release names, "2.0.2 → 2.1.0" (null where the installation recorded none), and this
   * release's floor: the oldest release it upgrades from (decision 043). Without an operation
   * only the floor.
   */
  readonly releases: { readonly from?: string | null; readonly to?: string | null; readonly floor: string };
  readonly steps?: readonly string[];
  readonly health?: UpgradeHealth;
  /** Why it was rolled back, or what left it `recovery_required`, with the failed step. */
  readonly cause?: string;
  readonly failedStep?: string;
  /** Earlier failures of this operation that a later outcome replaced, oldest first. */
  readonly history?: UpgradeReceipt['history'];
  /** PostgreSQL metadata only (decision 067): the path the metadata step took. */
  readonly metadataPath?: MetadataPath;
  /**
   * PostgreSQL metadata only: whether a rollback returns the metadata (`automatic`, after a schema
   * copy) or cannot (`operator_backup`, after an in-place migration: restore the database backup).
   */
  readonly metadataRollback?: 'automatic' | 'operator_backup';
}
let active = false;
function metadataOutcome({ metadataPath }: UpgradeReceipt) {
  if (!metadataPath) return {};
  return { metadataPath, metadataRollback: metadataPath === 'in_place' ? 'operator_backup' : 'automatic' } as const;
}
function describe(receipt: UpgradeReceipt | undefined): UpgradeResult {
  const { floor } = releaseIdentity;
  if (!receipt) return Object.freeze({ installationId: null, status: 'none', releases: { floor } });
  const { installationId, operationId, phase: status, from, to, steps } = receipt;
  const releases = { from: from.release ?? null, to: to.release ?? null, floor };
  const outcome = {
    ...(receipt.health ? { health: receipt.health } : {}),
    ...(receipt.cause ? { cause: receipt.cause } : {}),
    ...(receipt.failedStep ? { failedStep: receipt.failedStep } : {}),
    ...withHistory(receipt.history),
    ...metadataOutcome(receipt),
  };
  return Object.freeze({
    installationId,
    operationId,
    status,
    from: from.pins,
    to: to.pins,
    releases,
    steps,
    ...outcome,
  });
}
function directoryFor(input: UpgradeInput): string {
  const directory = input.upgradeDirectory;
  const root = input.request.root;
  const outside = (a: string, b: string) => relative(a, b).startsWith('..');
  if (
    typeof directory !== 'string' ||
    !isAbsolute(directory) ||
    normalize(directory) !== directory ||
    !outside(root, directory) ||
    !outside(directory, root)
  )
    throw new ProvisionError('invalid_input');
  return directory;
}
interface Session {
  readonly input: UpgradeInput;
  readonly directory: string;
  readonly fresh: () => Captured;
  readonly copy: Operation;
}
/** Removes this operation's fence from the selector; a selector already without it must name it. */
async function completeSelector(session: Session, existing: UpgradeReceipt, installed: Installed): Promise<void> {
  const { receipt, evaluation } = installed;
  if (!evaluation.current) throw new ProvisionError('recovery_required');
  if (receipt.upgradeFence === existing.operationId)
    await publishSelector(session.fresh(), receipt, { kind: 'activate' });
  else if (receipt.upgradeFence !== undefined || receipt.generation?.operationId !== existing.operationId)
    throw new ProvisionError('recovery_required');
}
/**
 * An operation activated in the app cannot go back: a selector that no longer matches (images
 * moved again) records `recovery_required` at step `activation`, retried with the same command.
 */
async function completeOrRecord(session: Session, existing: UpgradeReceipt, installed: Installed): Promise<void> {
  try {
    await completeSelector(session, existing, installed);
  } catch (error) {
    const moved = error instanceof ProvisionError && error.code === 'recovery_required';
    if (moved && (await activatedInApp(session.input.request.root, existing.operationId)))
      await recordRecovery(rollbackSession(session), existing, 'activation', 'images_moved');
    throw error;
  }
}
const activatable = (receipt: UpgradeReceipt | undefined): receipt is UpgradeReceipt =>
  receipt?.phase === 'awaiting_activation' || receipt?.failedStep === 'activation';
async function activate(session: Session, existing: UpgradeReceipt | undefined): Promise<UpgradeResult> {
  if (existing?.phase === 'activated') return describe(existing);
  if (!activatable(existing)) throw new UpgradeBlockedError(['not_awaiting_activation']);
  const c = session.fresh();
  const installed = await readInstalled(c);
  const leases = acquireLeases(c, installed.receipt);
  try {
    await completeOrRecord(session, existing, installed);
    const health = (await readHostRecord(c.request.root, existing.operationId))?.health ?? null;
    const { failedStep: _step, cause: _cause, history: _history, ...rest } = existing;
    void _step;
    void _cause;
    void _history;
    // An activation retried after `recovery_required` keeps that failure in the history.
    const done = { ...rest, ...withHistory(superseded(existing)), phase: 'activated' as const };
    await writeHostRecord(c.request.root, session.directory, done, { state: 'activated', health });
    return describe(await writeUpgradeReceipt(session.directory, done));
  } finally {
    leases.close();
  }
}
/** Administrator rollback, before activation only; the cause recorded is `administrator`. */
async function rollback(session: Session, existing: UpgradeReceipt | undefined): Promise<UpgradeResult> {
  if (!existing) throw new UpgradeBlockedError(['no_pending_upgrade']);
  return describe(await rollbackOperation(rollbackSession(session), existing, 'administrator'));
}
const rollbackSession = (session: Session): RollbackSession => ({
  request: session.input.request,
  directory: session.directory,
  fresh: session.fresh,
  copy: session.copy,
});
async function dispatch(session: Session): Promise<UpgradeResult> {
  await privateDirectory(session.directory, true);
  // After a rollback the receipt is archived; status, a rerun and prepare still find it.
  const existing = await readLastUpgrade(session.directory, session.input.request.root);
  switch (session.input.action) {
    case 'status':
      return describe(existing);
    case 'activate':
      return activate(session, existing);
    case 'rollback':
      return rollback(session, existing);
    case 'prepare':
      return prepare(session, existing);
    default:
      throw new ProvisionError('invalid_input');
  }
}
/** An interrupted `setup origin` finishes first; its records live outside the root. */
async function refuseOriginChange(session: Session): Promise<void> {
  if (!session.input.originDirectory) return;
  const { installationId } = await installedReceipt(session.fresh());
  if (await originChangePending(session.input.originDirectory, installationId))
    throw new UpgradeBlockedError(['origin_change']);
}
/** Phases that only `rollback` or `activate` can move on from. */
const heldPhases: Partial<Record<UpgradeReceipt['phase'], string>> = {
  rolling_back: 'rollback_pending',
  recovery_required: 'recovery_required',
};
async function prepare(session: Session, existing: UpgradeReceipt | undefined): Promise<UpgradeResult> {
  if (existing?.phase === 'awaiting_activation') return describe(existing);
  const held = existing && heldPhases[existing.phase];
  if (held) throw new UpgradeBlockedError([held]);
  if (terminal(existing)) await refuseOriginChange(session);
  const prepared = await prepareUpgrade(
    {
      directory: session.directory,
      fresh: session.fresh,
      copy: session.copy,
      extras: session.input.extras ?? [],
      limits: session.input.limits ?? defaultBackupLimits,
      operationId: randomUUID(),
      storeSeam: session.input.storeSeam,
      metadataSeam: session.input.metadataSeam,
    },
    existing,
  );
  if (prepared !== 'unchanged') {
    const { candidate, healthTiming: timing } = session.input;
    return describe(await healthStep({ ...rollbackSession(session), candidate, timing }, prepared));
  }
  const receipt = await installedReceipt(session.fresh());
  return Object.freeze({
    installationId: receipt.installationId,
    status: 'unchanged',
    releases: { floor: releaseIdentity.floor },
  });
}
/** Explicit offline upgrade entrypoint; one operation per process. Services must be stopped. */
export async function upgradeInstallation(input: UpgradeInput, context: ProvisionContext): Promise<UpgradeResult> {
  const directory = directoryFor(input);
  const fresh = () =>
    capture(input.request, { ...context, deadline: Math.min(context.deadline, performance.now() + 30_000) });
  fresh();
  if (active) throw new ProvisionError('conflict');
  active = true;
  try {
    return await dispatch({ input, directory, fresh, copy: { signal: context.signal, deadline: context.deadline } });
  } finally {
    active = false;
  }
}
