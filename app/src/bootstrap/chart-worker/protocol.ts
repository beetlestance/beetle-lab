import type { ArchiveLane } from '@beetle/contracts/stopped-archive';
import type { ChartJobReason } from '../../ports/chart-jobs.js';

/**
 * The spool the backend and the chart worker share (decision 065): `<root>/<attemptId>/` holds the
 * three extents (named by lane), `job.json` (the agent's hold, written last) and, once the worker
 * is done, `result.json`. Neither side reads a network, a database or a credential.
 */
export const JOB_FILE = 'job.json';
export const RESULT_FILE = 'result.json';
export const HISTORY_FILE = 'history.json';
export const HEARTBEAT_FILE = '.heartbeat';
/** Decision 084: a profile job is `<root>/profile-<sha256>/` with the file and, last, the job. */
export const PROFILE_JOB_FILE = 'profile-job.json';
export const PROFILE_DATA_FILE = 'profile.data';
export const SUMMARY_FILE = 'summary.json';
/** A profile is parsed whole, so its child gets more than the history child. */
export const PROFILE_HEAP_MB = 128;
export const PROFILE_DEADLINE_MS = 30_000;
/** A finished run's endpoint chart is `<root>/endpoints-<sha256>/` with the archive and, last, the job. */
export const ENDPOINT_JOB_FILE = 'endpoint-job.json';
export const ENDPOINT_DATA_FILE = 'endpoint.data';
export const ENDPOINT_FILE = 'endpoints.json';
export const LANES: readonly ArchiveLane[] = ['data', 'index', 'target'];
/** The wall-clock deadline of one job, from the child's start. */
export const JOB_DEADLINE_MS = 90_000;
/** The child's old-space cap; the measured peak heap is 30 MiB and 16 MiB fails. */
export const CHILD_HEAP_MB = 64;
/** What a failed child's exit code means; any signal is `limit`. */
export const EXIT_MALFORMED = 3;
export const EXIT_LIMIT = 4;

export type WorkerResult =
  | { readonly ok: true; readonly json: string; readonly digest: string }
  | { readonly ok: false; readonly reason: ChartJobReason };
