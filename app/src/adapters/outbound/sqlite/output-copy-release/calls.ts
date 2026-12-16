import type { OutputDeletionMetadata, OutputDeletionOperation } from '../../../../ports/output-deletion-metadata.js';
type Calls = Pick<OutputDeletionMetadata, 'scanCopyReleases' | 'copyReleaseRequest' | 'recordCopyRelease'>;
/** Store-side callers for the copy release operations; the worker validates both directions. */
export function copyReleaseCalls(call: (operation: OutputDeletionOperation) => Promise<unknown>): Calls {
  return {
    scanCopyReleases: (query) =>
      call({ kind: 'scanOutputCopyReleases', query }) as ReturnType<Calls['scanCopyReleases']>,
    copyReleaseRequest: (key) =>
      call({ kind: 'getOutputCopyReleaseRequest', key }) as ReturnType<Calls['copyReleaseRequest']>,
    recordCopyRelease: (request) =>
      call({ kind: 'recordOutputCopyRelease', request }) as ReturnType<Calls['recordCopyRelease']>,
  };
}
