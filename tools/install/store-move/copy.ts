import type {
  OutputBinding,
  OutputFileRecord,
} from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { ArtefactConflictError } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { S3ArtefactMover } from '../../../app/src/adapters/outbound/object-store/index.js';
import type { ArtefactCursor, ArtefactPage } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { ProvisionError } from '../types.js';
import { checkOperation } from '../upgrade/files.js';
import type { Operation } from '../upgrade/files.js';
import { placeLocal, publishedPath, sameLocalArtefact, withLocalSource } from './local.js';

/** Totals and the S3 proof's latest `Last-Modified`, carried in the record's checkpoint. */
export interface CopyProgress {
  readonly cursor: ArtefactCursor | null;
  readonly artefacts: number;
  readonly bytes: number;
  readonly lastModified: number | null;
}
export interface CopyPlan {
  readonly to: 'external' | 'local';
  readonly operationId: string;
  readonly backendData: string;
  /** The S3 side: the target (`external`) or the source (`local`). */
  readonly s3: S3ArtefactMover;
  readonly operation: Operation;
  /** One page of published artefacts from cold metadata. */
  readonly page: (cursor: ArtefactCursor) => ArtefactPage;
  /** Persists the checkpoint after each verified page. */
  readonly checkpoint: (progress: CopyProgress) => Promise<void>;
  /** Private crash seam for tests: throws after the named step. */
  readonly step?: (name: string) => void;
}

const UNVERIFIABLE: readonly unknown[] = ['integrity', 'damaged', 'custody_missing'];

/**
 * Port codes of the artefact adapters to setup codes. A store that does not answer, or a
 * deadline, leaves the move resumable (`io`, `deadline`, `cancelled`); a source or copy that
 * fails verification is `recovery_required`; a different object under a key is `conflict`.
 */
export function provisionCode(error: unknown): ProvisionError {
  if (error instanceof ProvisionError) return error;
  if (error instanceof ArtefactConflictError) return new ProvisionError('conflict', { cause: error });
  const code: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  if (UNVERIFIABLE.includes(code)) return new ProvisionError('recovery_required', { cause: error });
  if (code === 'cancelled' || code === 'deadline') return new ProvisionError(code, { cause: error });
  if (code === 'EEXIST') return new ProvisionError('conflict', { cause: error });
  return new ProvisionError('io', { cause: error });
}
/** Local file to S3: the upload verifies the source's SHA-256; the HEAD after it, the stored checksum. */
async function toExternal(plan: CopyPlan, record: OutputFileRecord<OutputBinding>): Promise<number | null> {
  const path = publishedPath(plan.backendData, record);
  const placed = await withLocalSource(path, record, (source) =>
    plan.s3.place(record, source, plan.operationId, plan.operation),
  );
  return placed.lastModified;
}
/** S3 object to a local file; the copy is re-read and must hold the sealed size, mode and SHA-256. */
async function toLocal(plan: CopyPlan, record: OutputFileRecord<OutputBinding>): Promise<null> {
  const path = publishedPath(plan.backendData, record);
  const existing = await sameLocalArtefact(path, record, plan.operation);
  if (existing === false) throw new ProvisionError('conflict');
  if (existing === undefined) {
    await placeLocal(plan.backendData, record, (write) => plan.s3.read(record, write, plan.operation));
    if ((await sameLocalArtefact(path, record, plan.operation)) !== true) throw new ProvisionError('recovery_required');
  }
  return null;
}
async function copyOne(plan: CopyPlan, record: OutputFileRecord<OutputBinding>): Promise<number | null> {
  checkOperation(plan.operation);
  try {
    return plan.to === 'external' ? await toExternal(plan, record) : await toLocal(plan, record);
  } catch (error) {
    throw provisionCode(error);
  }
}
const later = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
/**
 * Copies and verifies every published artefact from the checkpoint on, page by page, and
 * checkpoints after each page, so a rerun with the same operation resumes where it stopped.
 */
export async function copyArtefacts(plan: CopyPlan, from: CopyProgress): Promise<CopyProgress> {
  let progress = from;
  while (progress.cursor !== null) {
    let page: ArtefactPage;
    try {
      page = plan.page(progress.cursor);
    } catch (cause) {
      throw new ProvisionError('recovery_required', { cause });
    }
    let { artefacts, bytes, lastModified } = progress;
    for (const record of page.records) {
      lastModified = later(lastModified, await copyOne(plan, record));
      artefacts += 1;
      bytes += record.artifact.bytes;
      plan.step?.('artefact');
    }
    progress = { cursor: page.next, artefacts, bytes, lastModified };
    await plan.checkpoint(progress);
    plan.step?.('page');
  }
  return progress;
}
