import type { OutputDeletionFileKey } from '../../ports/output-deletion-metadata.js';
import { OutputByteError } from '../../ports/output-bytes.js';
import type { OutputFileContext, OutputFileJob } from '../../ports/output-bytes.js';
import type { OutputDeletionRuntimeOptions } from './types.js';
import { deletionFile } from './values.js';
export async function deletionStep(
  options: OutputDeletionRuntimeOptions,
  key: OutputDeletionFileKey,
  context: DeletionContext,
  own: <T>(job: OutputFileJob<T>) => Promise<T>,
): Promise<void> {
  check(context);
  const file = deletionFile(await options.metadata.getFile(key), key);
  check(context);
  const intent = { record: file.record, deletionId: file.deletionId, deletionVersion: file.deletionVersion };
  if (file.phase === 'absent') return;
  if (file.phase === 'pending_preparation') {
    const plan = await own(options.files.prepareRemoval(intent, jobContext(context)));
    progress(context);
    deletionFile(await options.metadata.recordPlan({ key, expectedVersion: file.version, plan }), key);
  } else {
    const plan = {
      ...intent,
      namespaceIdentity: file.namespaceIdentity!,
      preparationIdentity: file.preparationIdentity!,
    };
    const receipt = await own(options.files.remove(plan, jobContext(context)));
    progress(context);
    deletionFile(await options.metadata.recordAbsence({ key, expectedVersion: file.version, receipt }), key);
  }
  check(context);
}
/** A turn's bound measured since its last progress, not from its start (slow-storage decision 6). */
export interface DeletionContext {
  readonly signal: AbortSignal;
  readonly freeSpaceReserveBytes: number;
  readonly windowMs: number;
  deadline: number;
}
/** A turn that went its whole window without progress; the next turn resumes from metadata. */
export class DeletionStalled extends Error {
  constructor() {
    super('Deletion made no progress');
  }
}
export function deletionContext(signal: AbortSignal, freeSpaceReserveBytes: number, windowMs: number): DeletionContext {
  return { signal, freeSpaceReserveBytes, windowMs, deadline: performance.now() + windowMs };
}
/** Each passed check is progress and renews the window. */
export function check(context: DeletionContext): void {
  if (context.signal.aborted) throw Error('Deletion interrupted');
  const now = performance.now();
  if (now >= context.deadline) throw new DeletionStalled();
  context.deadline = now + context.windowMs;
}
/** A settled native job is progress: its own operations already ran under the same bound. */
function progress(context: DeletionContext): void {
  if (context.signal.aborted) throw Error('Deletion interrupted');
  context.deadline = performance.now() + context.windowMs;
}
/** A native job gets the whole window, renewed by each of its own returned operations. */
function jobContext(context: DeletionContext): OutputFileContext {
  check(context);
  return { signal: context.signal, deadline: context.deadline, freeSpaceReserveBytes: context.freeSpaceReserveBytes };
}
/** Expiry without progress is not a failure: nothing was decided, and metadata remains authority. */
export function stalledTurn(error: unknown): boolean {
  return error instanceof DeletionStalled || (error instanceof OutputByteError && error.code === 'deadline');
}
