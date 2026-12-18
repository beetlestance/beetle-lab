import type { RunSetAside } from '@beetle/contracts/api';
import { StorageError } from '../protocol.js';

export type SetAsideReason = RunSetAside['reason'];
export type SetAsideLane = RunSetAside['lane'];
export interface SetAsideAttempt {
  readonly attemptId: string;
  readonly runId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
}

/**
 * Decision 064: one attempt's stored records failed a per-attempt integrity check. Its code stays
 * `unavailable`, so a path that does not set attempts aside still stops the backend exactly as
 * before; only `setAsideRefusals` (every lane operation and retention Apply) and the lanes' own
 * catches turn it into a set-aside marker.
 */
export class AttemptIntegrityError extends StorageError {
  readonly attempt: SetAsideAttempt;
  constructor(
    attempt: SetAsideAttempt,
    readonly reason: SetAsideReason,
  ) {
    super('unavailable');
    this.name = 'AttemptIntegrityError';
    this.attempt = {
      attemptId: attempt.attemptId.toLowerCase(),
      runId: attempt.runId.toLowerCase(),
      organizationId: attempt.organizationId.toLowerCase(),
      workspaceId: attempt.workspaceId.toLowerCase(),
    };
  }
}
