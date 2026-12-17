import { isAbsolute, normalize, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { validatePrimitive } from '@beetle/contracts';
import { openS3ArtefactMover } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { S3ArtefactMover, S3Seam } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { ArtefactCursor, ArtefactPage } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { artefactStoreBinding, compareStoreBinding, s3StoreConfig } from '../../../app/src/bootstrap/store-binding.js';
import type { ArtefactStoreBinding, ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import { BindingChangedError, ProvisionError } from '../types.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { capture } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { paths } from '../src/configuration.js';
import type { Receipt } from '../src/receipt.js';
import { acquireLeases } from '../upgrade/quiescence.js';
import type { ColdLeases } from '../upgrade/quiescence.js';
import { copyArtefacts, provisionCode } from './copy.js';
import type { CopyProgress } from './copy.js';
import { quiescent, readPublishedPage } from './quiescence.js';
import { factFor, readFact, readStoreMoveRecord, writeFact, writeStoreMoveRecord } from './record.js';
import type { StoreMoveRecord } from './record.js';
import { bound, publishStores, readSelector } from './selector.js';

export { assertStoreMoveSettled, projectArtefactMoveFact, readStoreMoveRecord } from './record.js';
export type { StoreMoveRecord } from './record.js';

export interface StoreMoveArguments {
  /** Decision 049 moves artefacts; plan P6 moves metadata. */
  readonly store: 'artefacts' | 'metadata';
  readonly to: 'external' | 'local';
  readonly operationId: string;
}
/** `['store', 'move', artefacts|metadata, '--to', external|local, '--operation-id', <uuid>]`; else not this command. */
export function storeMoveArguments(args: readonly string[]): StoreMoveArguments | undefined {
  if (args[0] !== 'store') return undefined;
  const [, move, store, toFlag, to, idFlag, operationId] = args;
  const shaped = args.length === 7 && move === 'move' && toFlag === '--to' && idFlag === '--operation-id';
  if (!shaped || !oneOf(store, ['artefacts', 'metadata']) || !oneOf(to, ['external', 'local']))
    throw new ProvisionError('invalid_input');
  if (!validatePrimitive('uuid', operationId).ok) throw new ProvisionError('invalid_input');
  return { store, to, operationId: operationId! };
}
function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): value is T {
  return (allowed as readonly (string | undefined)[]).includes(value);
}
/** Private seams for tests; production passes none and reads everything cold. */
export interface StoreMoveSeam {
  readonly s3?: S3Seam;
  /** Replaces the cold metadata and Journal blockers (`inspectSchemas`). */
  readonly inspect?: () => readonly string[];
  /** Replaces the cold reader of published artefacts. */
  readonly page?: (cursor: ArtefactCursor) => ArtefactPage;
  /** Throws after the named step, standing in for a crash. */
  readonly step?: (name: string) => void;
}
export interface StoreMoveInput {
  /** The installed request, resolved without comparing the store environment (the move does). */
  readonly request: ProvisionRequest;
  readonly to: 'external' | 'local';
  readonly operationId: string;
  /** This run's redacted `BEETLE_S3_*` settings: the target, or the recorded source. */
  readonly settings: ArtefactStoreSettings | null;
  /** Private directories outside the root: the move record, and upgrade receipts. */
  readonly recordDirectory: string;
  readonly upgradeDirectory: string;
  readonly seam?: StoreMoveSeam;
}
export interface StoreMoveResult {
  readonly installationId: string;
  readonly operationId: string;
  readonly status: 'moved' | 'unchanged';
  readonly to: 'external' | 'local';
  readonly artefacts: number;
  readonly bytes: number;
}
interface Run {
  readonly input: StoreMoveInput;
  readonly context: ProvisionContext;
  readonly c: Captured;
  readonly receipt: Receipt;
  readonly leases: ColdLeases;
  readonly backendData: string;
}
let active = false;
function outside(directory: string, root: string): void {
  const away = (a: string, b: string) => relative(a, b).startsWith('..');
  if (!isAbsolute(directory) || normalize(directory) !== directory || !away(root, directory) || !away(directory, root))
    throw new ProvisionError('invalid_input');
}
/** A configuration step of at most 30 s inside the move's longer deadline. */
const step = (request: ProvisionRequest, context: ProvisionContext) =>
  capture(request, { ...context, deadline: Math.min(context.deadline, performance.now() + 30_000) });
const storeChanged = (cause?: unknown) => new BindingChangedError(['artefact_store'], { cause });

/** The S3 binding this move works with: the target from the environment, or the recorded source. */
function bindingFor(input: StoreMoveInput, receipt: Receipt): ArtefactStoreBinding {
  if (input.to === 'external') {
    if (!input.settings) throw storeChanged();
    return artefactStoreBinding(input.settings, receipt.installationId).artefacts;
  }
  try {
    const selection = compareStoreBinding(input.settings, receipt.stores);
    if (selection.kind !== 'external') throw storeChanged();
    return selection.artefacts;
  } catch (cause) {
    throw cause instanceof BindingChangedError ? cause : storeChanged(cause);
  }
}
/** A rerun of this operation: `done` once switched; before the switch the environment must name the same store. */
function resumed(input: StoreMoveInput, receipt: Receipt, existing: StoreMoveRecord): StoreMoveRecord | 'done' {
  if (existing.to !== input.to) throw new ProvisionError('conflict');
  if (existing.state === 'switched') return 'done';
  const switched = bound(receipt, 'artefacts', input.to === 'external' ? existing.binding : undefined);
  if (!switched && JSON.stringify(bindingFor(input, receipt)) !== JSON.stringify(existing.binding))
    throw storeChanged();
  return existing;
}
const artefactsLocal = (receipt: Receipt) => receipt.stores?.artefacts === undefined;
/** The record to resume, `done` for a replay of a switched move, or undefined to start one. */
function decide(input: StoreMoveInput, receipt: Receipt, existing: StoreMoveRecord | undefined) {
  if (existing?.operationId === input.operationId && existing.state !== 'failed')
    return resumed(input, receipt, existing);
  if (existing?.state === 'copying' || existing?.state === 'switching') throw new ProvisionError('store_move_required');
  if ((input.to === 'external') !== artefactsLocal(receipt)) throw new ProvisionError('conflict');
  bindingFor(input, receipt);
  return undefined;
}
/** Records the move before its fact: the backend refuses from the fact on; setup from the record. */
async function begin(run: Run): Promise<StoreMoveRecord> {
  const previous = await readFact(run.backendData);
  if (previous?.state === 'copying') throw new ProvisionError('recovery_required');
  const record = await writeStoreMoveRecord(run.input.recordDirectory, {
    operationId: run.input.operationId,
    to: run.input.to,
    state: 'copying',
    binding: bindingFor(run.input, run.receipt),
    previous,
    cursor: { lane: 'runs', after: null },
    artefacts: 0,
    bytes: 0,
    lastModified: null,
    movedAt: null,
  });
  run.input.seam?.step?.('recorded');
  await writeFact(run.backendData, factFor(record));
  run.input.seam?.step?.('fact');
  return record;
}
function openMover(run: Run, record: StoreMoveRecord): S3ArtefactMover {
  const seam = run.input.seam?.s3 ? { seam: run.input.seam.s3 } : {};
  const earlier = record.previous;
  // Moving back: the bucket may hold copies of an earlier move into it, under their local identity.
  const moved =
    record.to === 'local' && earlier?.state === 'switched' && earlier.to === 's3' && earlier.movedAt !== null
      ? { moved: { operationId: earlier.operationId, movedAtMs: Date.parse(earlier.movedAt) } }
      : {};
  return openS3ArtefactMover(s3StoreConfig(record.binding), { ...seam, ...moved });
}
async function pages(run: Run, record: StoreMoveRecord, mover: S3ArtefactMover): Promise<CopyProgress> {
  const operation = { signal: run.context.signal, deadline: run.context.deadline };
  if (record.to === 'external') {
    await mover.claim(operation).catch((error: unknown) => {
      throw provisionCode(error);
    });
    run.input.seam?.step?.('marker');
  }
  const save = (progress: CopyProgress) =>
    writeStoreMoveRecord(run.input.recordDirectory, { ...record, ...progress }).then(() => undefined);
  return copyArtefacts(
    {
      to: record.to,
      operationId: record.operationId,
      backendData: run.backendData,
      s3: mover,
      operation,
      page: run.input.seam?.page ?? ((cursor) => readPublishedPage(run.c, cursor)),
      checkpoint: save,
      ...(run.input.seam?.step ? { step: run.input.seam.step } : {}),
    },
    record,
  );
}
/**
 * Copies and verifies every artefact, then fixes `movedAt` no earlier than any copy the S3 proof
 * must accept. A verification failure records `failed` and restores the previous fact: nothing
 * was switched, so the installation starts on its old store. Other failures stay resumable.
 */
async function copy(run: Run, record: StoreMoveRecord): Promise<StoreMoveRecord> {
  const mover = openMover(run, record);
  try {
    const progress = await pages(run, record, mover);
    const movedAt = new Date(Math.max(Date.now(), progress.lastModified ?? 0)).toISOString();
    const next = { ...record, ...progress, state: 'switching' as const, movedAt };
    const switching = await writeStoreMoveRecord(run.input.recordDirectory, next);
    run.input.seam?.step?.('switching');
    return switching;
  } catch (error) {
    if (error instanceof ProvisionError && (error.code === 'recovery_required' || error.code === 'conflict')) {
      const failed = await writeStoreMoveRecord(run.input.recordDirectory, {
        ...record,
        state: 'failed',
        movedAt: null,
      });
      await writeFact(run.backendData, factFor(failed));
    }
    throw error;
  } finally {
    mover.close();
  }
}
/** One selector rename, then the switched fact and record; each step is skipped once done. */
async function switchOver(run: Run, record: StoreMoveRecord): Promise<StoreMoveRecord> {
  const target = record.to === 'external' ? record.binding : undefined;
  if (!bound(run.receipt, 'artefacts', target)) {
    await publishStores(step(run.input.request, run.context), run.receipt, 'artefacts', target, record.operationId);
    run.input.seam?.step?.('renamed');
  }
  const switched = { ...record, state: 'switched' as const };
  await writeFact(run.backendData, factFor(switched));
  run.input.seam?.step?.('switched_fact');
  return writeStoreMoveRecord(run.input.recordDirectory, switched);
}
async function advance(run: Run, resumed: StoreMoveRecord | undefined): Promise<StoreMoveRecord> {
  let record = resumed;
  if (record === undefined || record.state === 'copying') {
    await quiescent(run.c, run.receipt, {
      authority: run.leases.journalAuthority,
      upgradeDirectory: run.input.upgradeDirectory,
      ...(run.input.seam?.inspect ? { inspect: run.input.seam.inspect } : {}),
    });
    record = await copy(run, record ?? (await begin(run)));
  }
  return switchOver(run, record);
}
function result(receipt: Receipt, record: StoreMoveRecord, status: StoreMoveResult['status']): StoreMoveResult {
  const { operationId, to, artefacts, bytes } = record;
  return Object.freeze({ installationId: receipt.installationId, operationId, status, to, artefacts, bytes });
}
/**
 * Decision 049: `setup store move artefacts`. Services stopped, both startup leases held for the
 * whole move, the upgrade quiescence checks; every published artefact is copied and verified,
 * then one selector rename switches the binding. Sources are kept. Resumable by operation ID.
 */
export async function moveArtefactStore(input: StoreMoveInput, context: ProvisionContext): Promise<StoreMoveResult> {
  if (!validatePrimitive('uuid', input.operationId).ok || !['external', 'local'].includes(input.to))
    throw new ProvisionError('invalid_input');
  outside(input.recordDirectory, input.request.root);
  outside(input.upgradeDirectory, input.request.root);
  if (active) throw new ProvisionError('conflict');
  active = true;
  try {
    const c = step(input.request, context);
    const receipt = await readSelector(c);
    const existing = await readStoreMoveRecord(input.recordDirectory);
    const decided = decide(input, receipt, existing);
    if (decided === 'done') return result(receipt, existing!, 'unchanged');
    const leases = acquireLeases(c, receipt);
    try {
      const backendData = paths(c.request.root).backendData;
      const run: Run = { input, context, c, receipt, leases, backendData };
      return result(receipt, await advance(run, decided), 'moved');
    } finally {
      leases.close();
    }
  } finally {
    active = false;
  }
}
