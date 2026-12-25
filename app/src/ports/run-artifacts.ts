import type { RunArtifactPage } from '@beetle/contracts/api';
import type { RunKey } from './runs.js';
import type { OutputFileRecord } from './output-bytes.js';
export interface RunArtifactListQuery extends RunKey {
  readonly attemptId: string;
  readonly limit: number;
  readonly cursor?: string;
  /** Only files of these kinds, all in one page: a small read the large-read lane does not count. */
  readonly kinds?: readonly string[];
}
export interface RunAttemptReadKey extends RunKey {
  readonly attemptId: string;
}
export interface RunArtifactKey extends RunAttemptReadKey {
  readonly artifactId: string;
}
/** Decision 099: where a heap snapshot comes from, which decides who may download it. */
export interface SnapshotSource {
  readonly adminsOnly: boolean;
  /** The environment's name when the run was created; null for a suite without environments. */
  readonly environment: string | null;
}
export interface PublishedArtifactRead {
  readonly record: OutputFileRecord;
  readonly kind: string;
  /** Present for a heap snapshot and for nothing else. */
  readonly snapshot?: SnapshotSource;
}
/** Scoped immutable publication reads; neither a writer claim nor native IO. */
export interface RunArtifactsReader {
  listRunArtifacts(query: RunArtifactListQuery): Promise<RunArtifactPage>;
  getRunArtifact(key: RunArtifactKey): Promise<PublishedArtifactRead>;
}
