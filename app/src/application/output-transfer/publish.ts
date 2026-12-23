import type { OutputBinding } from '../../domain/output-owner/index.js';
import type { OutputFileRecord } from '../../ports/output-bytes.js';
import { transferArtifact } from './artifact.js';
import type { ArtifactTransfer } from './artifact.js';

/** The file store runs two jobs at once, so more publications would only wait for it. */
const PUBLISHING = 2;

/**
 * Finishes every artifact, a few at a time. A failure stops new ones from starting; those already
 * started run to their end first, so no publication is left running behind the caller.
 */
export async function publishAll(
  transferOf: (ordinal: number) => ArtifactTransfer,
  records: readonly OutputFileRecord<OutputBinding>[],
): Promise<void> {
  // An artifact still missing bytes asks the agent for pieces; those go one at a time, which leaves
  // the connection's other source call free.
  const staged = records.every(
    ({ artifact }) => artifact.phase !== 'transferring' || artifact.offset === artifact.bytes,
  );
  let next = 0;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure && next < records.length) {
      const record = records[next++]!;
      try {
        await transferArtifact(transferOf(record.artifact.ordinal), record);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: staged ? PUBLISHING : 1 }, worker));
  if (failure) throw failure.error;
}
