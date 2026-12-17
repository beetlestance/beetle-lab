import { createHash } from 'node:crypto';
import { isAbsolute, normalize, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { validatePrimitive } from '@beetle/contracts';
import { moveToPostgres, moveToSqlite } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import type { MoveSeam, MoveSummary } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import { measureRoundTrips } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import { compareMetadataBinding, metadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import type { MetadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import { BindingChangedError, ProvisionError } from '../types.js';
import type { MetadataSetup, MetadataStoreReport, ProvisionContext, ProvisionRequest } from '../types.js';
import { canonical, capture } from '../src/capture.js';
import type { Captured } from '../src/capture.js';
import { paths } from '../src/configuration.js';
import { connectMetadata, metadataProvisionError, metadataReport } from '../src/metadata-store.js';
import type { Receipt } from '../src/receipt.js';
import { acquireLeases } from '../upgrade/quiescence.js';
import type { ColdLeases, ColdMetadataReader } from '../upgrade/quiescence.js';
import {
  assertNoLocalMetadata,
  keepSource,
  metadataPath,
  placeStaged,
  removeStaged,
  stagedPath,
} from './metadata-files.js';
import { readMetadataMoveRecord, writeMetadataMoveRecord } from './metadata-record.js';
import type { MetadataMoveRecord } from './metadata-record.js';
import { quiescent } from './quiescence.js';
import { bound, publishStores, readSelector } from './selector.js';

export interface MetadataMoveSeam {
  /** Replaces the cold metadata and Journal blockers. */
  readonly inspect?: () => readonly string[];
  /** Throws after the named step, standing in for a crash. */
  readonly step?: (name: string) => void;
  readonly copy?: MoveSeam;
}
export interface MetadataMoveInput {
  readonly request: ProvisionRequest;
  readonly to: 'external' | 'local';
  readonly operationId: string;
  /** This run's BEETLE_DATABASE_*: the target, or the recorded source. */
  readonly metadata: MetadataSetup | null;
  readonly recordDirectory: string;
  readonly upgradeDirectory: string;
  readonly seam?: MetadataMoveSeam;
}
export interface MetadataMoveResult {
  readonly installationId: string;
  readonly operationId: string;
  readonly status: 'moved' | 'unchanged';
  readonly to: 'external' | 'local';
  readonly tables: number;
  readonly rows: number;
  /** A move to Postgres: the round trip setup measured (decision 044's 1 ms condition). */
  readonly metadataStore?: MetadataStoreReport;
}
interface Run {
  readonly input: MetadataMoveInput;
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
const step = (request: ProvisionRequest, context: ProvisionContext) =>
  capture(request, { ...context, deadline: Math.min(context.deadline, performance.now() + 30_000) });
const changed = (cause?: unknown) => new BindingChangedError(['metadata_store'], { cause });

/** The Postgres side: the target the environment names, or the recorded source it must match. */
function bindingFor(input: MetadataMoveInput, receipt: Receipt): MetadataStoreBinding {
  if (input.to === 'external') {
    if (!input.metadata) throw new ProvisionError('invalid_input');
    try {
      return metadataStoreBinding(input.metadata.settings, receipt.installationId);
    } catch (cause) {
      throw new ProvisionError('invalid_input', { cause });
    }
  }
  try {
    const recorded = compareMetadataBinding(input.metadata?.settings ?? null, receipt.stores?.metadata);
    if (!recorded) throw new ProvisionError('conflict');
    return recorded;
  } catch (cause) {
    throw cause instanceof ProvisionError ? cause : changed(cause);
  }
}
/** The record to resume, `done` for a replay of a switched move, or undefined to start one. */
function decide(input: MetadataMoveInput, receipt: Receipt, existing: MetadataMoveRecord | undefined) {
  if (existing?.operationId === input.operationId && existing.state !== 'failed')
    return resumed(input, receipt, existing);
  if (existing?.state === 'copying' || existing?.state === 'switching') throw new ProvisionError('store_move_required');
  if ((input.to === 'external') !== (receipt.stores?.metadata === undefined)) throw new ProvisionError('conflict');
  bindingFor(input, receipt);
  return undefined;
}
/** A rerun of this operation: `done` once switched; before the switch the environment must name the same database. */
function resumed(
  input: MetadataMoveInput,
  receipt: Receipt,
  existing: MetadataMoveRecord,
): MetadataMoveRecord | 'done' {
  if (existing.to !== input.to) throw new ProvisionError('conflict');
  if (existing.state === 'switched') return 'done';
  const switched = bound(receipt, 'metadata', input.to === 'external' ? existing.binding : undefined);
  if (!switched && canonical(bindingFor(input, receipt)) !== canonical(existing.binding)) throw changed();
  return existing;
}
/** Cold reads of the bound Postgres metadata through setup's session, read-only while they run. */
function postgresReader(db: PostgresConnection): ColdMetadataReader {
  return (read) => {
    db.execNative('SET default_transaction_read_only = on');
    try {
      return read(db);
    } finally {
      db.execNative('RESET default_transaction_read_only');
    }
  };
}
function combined(summary: MoveSummary): string {
  return createHash('sha256')
    .update(JSON.stringify([summary.tables, summary.marks]))
    .digest('hex');
}
async function copied(run: Run, db: PostgresConnection): Promise<MoveSummary> {
  const ids = { installationId: run.receipt.installationId, operationId: run.input.operationId };
  if (run.input.to === 'external') {
    const source = new DatabaseSync(metadataPath(run.backendData), { readOnly: true, timeout: 100 });
    try {
      return moveToPostgres(source, db, ids, run.input.seam?.copy);
    } finally {
      source.close();
    }
  }
  await assertNoLocalMetadata(run.backendData);
  await removeStaged(run.backendData, ids.operationId);
  try {
    return moveToSqlite(db, stagedPath(run.backendData, ids.operationId), ids, run.input.seam?.copy);
  } catch (error) {
    await removeStaged(run.backendData, ids.operationId);
    throw error;
  }
}
function begin(run: Run): Promise<MetadataMoveRecord> {
  const { input } = run;
  return writeMetadataMoveRecord(input.recordDirectory, {
    operationId: input.operationId,
    to: input.to,
    state: 'copying',
    binding: bindingFor(input, run.receipt),
    tables: 0,
    rows: 0,
    digest: null,
  });
}
/** A refusal or a copy that did not verify is final for this operation; anything else stays resumable. */
async function failed(run: Run, record: MetadataMoveRecord, error: unknown): Promise<never> {
  const failure = metadataProvisionError(error);
  if (failure.code === 'recovery_required' || failure.code === 'conflict')
    await writeMetadataMoveRecord(run.input.recordDirectory, { ...record, state: 'failed', digest: null });
  throw failure;
}
/**
 * Quiescence, then the copy into the target's one transaction, verified there. A refusal or a
 * copy that does not verify records `failed`: the target was rolled back, the binding stays.
 * A database that stops answering leaves `copying`, and a rerun starts the copy again.
 */
async function copy(run: Run, existing: MetadataMoveRecord | undefined) {
  const { input } = run;
  const db = await connectMetadata(input.metadata!, run.receipt.installationId, run.context);
  try {
    await quiescent(run.c, run.receipt, {
      authority: run.leases.journalAuthority,
      upgradeDirectory: input.upgradeDirectory,
      ...(input.seam?.inspect ? { inspect: input.seam.inspect } : {}),
      ...(input.to === 'local' ? { metadata: postgresReader(db) } : {}),
    });
    const report =
      input.to === 'external' ? metadataReport(input.metadata!.settings, measureRoundTrips(db)) : undefined;
    const record = existing ?? (await begin(run));
    input.seam?.step?.('recorded');
    const summary = await copied(run, db).catch((error: unknown) => failed(run, record, error));
    input.seam?.step?.('copied');
    const next = { ...record, state: 'switching' as const, tables: summary.tables.length, rows: summary.rows };
    return {
      record: await writeMetadataMoveRecord(input.recordDirectory, { ...next, digest: combined(summary) }),
      report,
    };
  } finally {
    await db.closed().catch(() => undefined);
  }
}
/** The selector rename and the local file step, each skipped once done; then `switched`. */
async function switchOver(run: Run, record: MetadataMoveRecord): Promise<MetadataMoveRecord> {
  const target = record.to === 'external' ? record.binding : undefined;
  const rename = async () => {
    if (bound(run.receipt, 'metadata', target)) return;
    await publishStores(step(run.input.request, run.context), run.receipt, 'metadata', target, record.operationId);
    run.input.seam?.step?.('renamed');
  };
  if (record.to === 'external') {
    await rename();
    await keepSource(run.backendData, record.operationId);
  } else {
    await placeStaged(run.backendData, record.operationId);
    run.input.seam?.step?.('placed');
    await rename();
  }
  return writeMetadataMoveRecord(run.input.recordDirectory, { ...record, state: 'switched' });
}
function result(
  receipt: Receipt,
  record: MetadataMoveRecord,
  status: MetadataMoveResult['status'],
  report?: MetadataStoreReport,
): MetadataMoveResult {
  const { operationId, to, tables, rows } = record;
  const extra = report ? { metadataStore: report } : {};
  return Object.freeze({ installationId: receipt.installationId, operationId, status, to, tables, rows, ...extra });
}
/**
 * Plan P6: `setup store move metadata --to external|local --operation-id <uuid>`. Services
 * stopped, both startup leases and the database's advisory lock held, the upgrade quiescence
 * checks on the source; every table is copied and verified in one target transaction, then one
 * selector rename switches the binding. The source is kept. Resumable by operation ID.
 */
export async function moveMetadataStore(
  input: MetadataMoveInput,
  context: ProvisionContext,
): Promise<MetadataMoveResult> {
  if (!validatePrimitive('uuid', input.operationId).ok || !['external', 'local'].includes(input.to))
    throw new ProvisionError('invalid_input');
  outside(input.recordDirectory, input.request.root);
  outside(input.upgradeDirectory, input.request.root);
  if (active) throw new ProvisionError('conflict');
  active = true;
  try {
    const c = step(input.request, context);
    const receipt = await readSelector(c);
    const existing = await readMetadataMoveRecord(input.recordDirectory);
    const decided = decide(input, receipt, existing);
    if (decided === 'done') return result(receipt, existing!, 'unchanged');
    const leases = acquireLeases(c, receipt);
    try {
      const run: Run = { input, context, c, receipt, leases, backendData: paths(c.request.root).backendData };
      const copiedNow = decided?.state === 'switching' ? undefined : await copy(run, decided);
      const record = await switchOver(run, copiedNow?.record ?? decided!);
      return result(receipt, record, 'moved', copiedNow?.report);
    } finally {
      leases.close();
    }
  } finally {
    active = false;
  }
}
