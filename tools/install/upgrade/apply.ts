import { join } from 'node:path';
import { JOURNAL_SCHEMA_VERSION } from '../../../agent/src/journal/cold-inspection/index.js';
import { METADATA_SCHEMA_VERSION } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { ProvisionError, UpgradeBlockedError } from '../types.js';
import { canonical } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { PrivateFiles } from '../src/files.js';
import { inspect } from '../src/inspection.js';
import { readReceipt } from '../src/receipt.js';
import type { Receipt } from '../src/receipt.js';
import { evaluate, imagePins } from '../src/selection.js';
import { migrateState, stateBlockers } from './state.js';
import { releaseBlockers, releaseIdentity, schemaBlockers } from '../src/release.js';
import type { Evaluation } from '../src/selection.js';
import { takeBackup } from './backup.js';
import { refuseInsufficientSpace } from './space.js';
import type { BackupLimits } from './backup.js';
import { privateDirectory } from './files.js';
import type { Operation } from './files.js';
import { acquireLeases, dockerBlockers, inspectSchemas, recoveryControlSchema } from './quiescence.js';
import type { ColdLeases } from './quiescence.js';
import { archiveUpgradeReceipt, operationDirectory, terminal, writeUpgradeReceipt } from './receipt.js';
import type { UpgradeReceipt, UpgradeStep } from './receipt.js';
import { configureJournal, migrateMetadata, publishSelector } from './steps.js';
import { refuseUnreachableStore } from './store.js';
import {
  chooseMetadataPath,
  migratePostgresMetadata,
  preflightMetadataStore,
  withColdMetadata,
} from './metadata-schema.js';
import type { MetadataStepSeam } from './metadata-schema.js';
import type { S3Seam } from '../../../app/src/adapters/outbound/object-store/index.js';

export interface Installed {
  readonly receipt: Receipt;
  readonly evaluation: Evaluation;
}
/** Ready receipt plus fresh read-only facts; the caller decides what a difference means. */
export async function readInstalled(c: Captured): Promise<Installed> {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    await files.pin(join(c.request.root, 'config'));
    const receipt = await readReceipt(c, files);
    return { receipt, evaluation: await evaluate(c, files, receipt, await inspect(c)) };
  } finally {
    await files.close();
  }
}
export interface PrepareInput {
  readonly directory: string;
  readonly fresh: () => Captured;
  readonly copy: Operation;
  readonly extras: readonly { readonly name: string; readonly path: string }[];
  readonly limits: BackupLimits;
  readonly operationId: string;
  /** Private S3 fault seam for tests; production reads the store with the process credentials. */
  readonly storeSeam?: S3Seam | undefined;
  /** Private fault seam for the PostgreSQL metadata step in tests (plan P7). */
  readonly metadataSeam?: MetadataStepSeam | undefined;
}
type Progress = Omit<UpgradeReceipt, 'updatedAt'>;
async function quiescent(c: Captured, installed: Installed, leases: ColdLeases, open: UpgradeReceipt | undefined) {
  const { receipt, evaluation } = installed;
  const agent = evaluation.selection.selected['agent.json'] as { installation?: { expectedDaemonId?: unknown } };
  // Plan P7: PostgreSQL metadata is read through setup's session on the bound schema.
  const schemas = await withColdMetadata(c, receipt, async (reader) =>
    inspectSchemas(c, receipt, leases.journalAuthority, reader, open?.from.metadataSchema),
  );
  const docker = await dockerBlockers(c, receipt.installationId, String(agent.installation?.expectedDaemonId));
  // Once the fence is committed the selector names the target release while migration resumes.
  const observed = receipt.upgradeFence ? {} : { metadata: schemas.metadataSchema, journal: schemas.journalSchema };
  const blockers = [
    ...releaseBlockers(receipt.release),
    ...schemaBlockers(receipt.release, observed),
    ...docker,
    ...schemas.blockers,
  ];
  if (blockers.length) throw new UpgradeBlockedError(blockers, receipt.release);
  return schemas;
}
function begin(input: PrepareInput, installed: Installed, schemas: { metadataSchema: number; journalSchema: number }) {
  const { receipt, evaluation } = installed;
  return {
    version: 1 as const,
    operationId: input.operationId,
    installationId: receipt.installationId,
    phase: 'backing_up' as const,
    from: {
      release: receipt.release ?? null,
      pins: imagePins(evaluation.selection.selected['agent.json']),
      metadataSchema: schemas.metadataSchema,
      journalSchema: schemas.journalSchema,
    },
    to: {
      release: releaseIdentity.release,
      pins: imagePins(evaluation.expected['agent.json']),
      metadataSchema: METADATA_SCHEMA_VERSION,
      journalSchema: JOURNAL_SCHEMA_VERSION,
    },
    backup: null,
    steps: [],
  } satisfies Progress;
}
/** Images must not move again while an operation is open; a resume binds the recorded target. */
function bindTarget(progress: Progress, installed: Installed): void {
  const { receipt, evaluation } = installed;
  if (progress.installationId !== receipt.installationId) throw new ProvisionError('recovery_required');
  const configured = receipt.upgradeFence === progress.operationId;
  const target = imagePins(evaluation.expected['agent.json']);
  if (canonical(target) !== canonical(progress.to.pins)) throw new UpgradeBlockedError(['images_moved']);
  if (configured ? !evaluation.current : !evaluation.imagesMoved) throw new ProvisionError('recovery_required');
  if (receipt.upgradeFence !== undefined && !configured) throw new ProvisionError('recovery_required');
  if (configured && progress.backup === null) throw new ProvisionError('recovery_required');
}
async function backup(input: PrepareInput, progress: Progress, c: Captured): Promise<Progress> {
  const directory = operationDirectory(input.directory, progress.operationId);
  await privateDirectory(directory, true);
  const header = { operationId: progress.operationId, installationId: progress.installationId };
  const seal = await takeBackup(
    { root: c.request.root, extras: input.extras, directory, header },
    input.limits,
    input.copy,
  );
  return writeUpgradeReceipt(input.directory, { ...progress, phase: 'applying', backup: seal, steps: [] });
}
const record = (directory: string, progress: Progress, step: UpgradeStep) =>
  writeUpgradeReceipt(directory, { ...progress, steps: [...progress.steps, step] });
async function applySteps(input: PrepareInput, progress: Progress, installed: Installed): Promise<Progress> {
  let selector = installed.receipt;
  if (!progress.steps.includes('configuration')) {
    if (selector.upgradeFence !== progress.operationId)
      selector = await publishSelector(input.fresh(), selector, {
        kind: 'fence',
        operationId: progress.operationId,
        configurations: installed.evaluation.expected,
      });
    progress = await record(input.directory, progress, 'configuration');
  }
  // Non-database formats, inside the backup and before anything opens them; recorded only
  // when a step ran, so a receipt without one stays readable by releases from the floor up.
  if (!progress.steps.includes('state') && (await migrateState(input.fresh().request.root)))
    progress = await record(input.directory, progress, 'state');
  if (!progress.steps.includes('journal')) {
    await configureJournal(input.fresh(), selector, selector.authority!);
    progress = await record(input.directory, progress, 'journal');
  }
  if (!progress.steps.includes('metadata')) {
    if (selector.stores?.metadata) progress = await migrateBoundMetadata(input, progress, selector);
    else await migrateMetadata(input.fresh(), selector);
    progress = await record(input.directory, progress, 'metadata');
  }
  return progress;
}
/**
 * Decision 067: the PostgreSQL path is recorded before the step runs, so a rollback after a crash
 * inside it still knows the metadata may have been migrated in place.
 */
async function migrateBoundMetadata(input: PrepareInput, progress: Progress, selector: Receipt): Promise<Progress> {
  const { operationId } = progress;
  const path = await chooseMetadataPath(input.fresh(), selector, operationId, progress.metadataPath);
  if (progress.metadataPath !== path)
    progress = await writeUpgradeReceipt(input.directory, { ...progress, metadataPath: path });
  await migratePostgresMetadata(input.fresh, selector, operationId, path, input.metadataSeam);
  return progress;
}
/** With no open operation: current pins are `unchanged`; any drift but moved images is recovery. */
function settled({ receipt, evaluation }: Installed): boolean {
  if (evaluation.current && !receipt.upgradeFence) return true;
  if (!evaluation.imagesMoved) throw new ProvisionError('recovery_required');
  return false;
}
/**
 * Named before the lease: a release out of range, and a recovery control of another schema,
 * which cannot be leased. Once the fence is set the selector names this release.
 */
async function refuseEarly(c: Captured, installed: Installed): Promise<void> {
  const fenced = installed.receipt.upgradeFence !== undefined;
  const recoveryControl = fenced ? undefined : recoveryControlSchema(c);
  const early = schemaBlockers(installed.receipt.release, { recoveryControl });
  const release = releaseBlockers(installed.receipt.release);
  // Formats outside the floor's to this release's versions; once fenced, the state step owns them.
  const state = fenced ? [] : await stateBlockers(c.request.root);
  const items = [...release, ...early, ...state];
  if (items.length) throw new UpgradeBlockedError(items, installed.receipt.release);
}
async function refuseSmallVolume(input: PrepareInput, existing: UpgradeReceipt | undefined, c: Captured) {
  const open = existing && !terminal(existing) ? operationDirectory(input.directory, existing.operationId) : null;
  await refuseInsufficientSpace({
    root: c.request.root,
    extras: input.extras,
    directory: input.directory,
    reclaimable: open ? [join(open, 'backup'), join(open, 'backup.partial')] : [],
    limits: input.limits,
    operation: input.copy,
  });
}
/**
 * Offline upgrade preparation. Order: the store preflights (S3 and PostgreSQL bindings only),
 * leases and quiescence, free space for the copy (decision 071), durable receipt, sealed cold backup, one atomic selector commit (new
 * pins plus fence), Journal approval, metadata migration (on PostgreSQL, the verified schema copy
 * and a second rename binding it, or without `CREATE` the bound schema in place); the caller then checks the candidate with the leases released
 * (`check.ts`). Every step is idempotent; a rerun resumes from the receipt.
 * Until the selector commit nothing in the installation has changed, so a resume before
 * that point retakes the backup instead of trusting an older one.
 */
export async function prepareUpgrade(
  input: PrepareInput,
  existing: UpgradeReceipt | undefined,
): Promise<UpgradeReceipt | 'unchanged'> {
  const c = input.fresh();
  const installed = await readInstalled(c);
  if (terminal(existing) && settled(installed)) return 'unchanged';
  await refuseEarly(c, installed);
  // Decision 044: an S3-bound installation's store answers with its marker, before the fence.
  await refuseUnreachableStore(installed.receipt, c.context.deadline, input.storeSeam);
  // Plan P7: a PostgreSQL metadata store answers and names this installation.
  await preflightMetadataStore(c, installed.receipt);
  const leases = acquireLeases(c, installed.receipt);
  try {
    // An open operation may have migrated the metadata already: its source release decides what it carries.
    const open = existing && !terminal(existing) ? existing : undefined;
    const schemas = await quiescent(c, installed, leases, open);
    // Decision 071: no fence yet means the copy is still to be taken; check the space first.
    if (installed.receipt.upgradeFence === undefined) await refuseSmallVolume(input, existing, c);
    if (existing && terminal(existing)) await archiveUpgradeReceipt(input.directory, existing);
    let progress: Progress = open ?? (await writeUpgradeReceipt(input.directory, begin(input, installed, schemas)));
    bindTarget(progress, installed);
    if (installed.receipt.upgradeFence !== progress.operationId) progress = await backup(input, progress, c);
    return (await applySteps(input, progress, installed)) as UpgradeReceipt;
  } finally {
    leases.close();
  }
}
