/** Decision 090: `BEETLE_MAX_RUN_TIME`, applied by ordinary setup as an offline capacity change. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { unfinishedColdWork } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import type { SqlConnection } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { capture } from '../src/capture.js';
import { paths } from '../src/configuration.js';
import { withColdMetadata } from '../upgrade/metadata-schema.js';
import type { ProvisionContext, ProvisionRequest } from '../types.js';
import { RunTimeRefusedError } from '../types.js';
import { LONG_RUN } from '../starter/long-runs.js';
import { filesFor, readState } from './state.js';
import { changeInstalledCapacity, effectiveRequest } from './index.js';

export const RUN_TIME_VARIABLE = 'BEETLE_MAX_RUN_TIME';
const UNITS = { s: 1000, m: 60_000 } as const;

/** Whole seconds or minutes, at most 35 minutes; unset or empty asks for nothing. Read before anything is written. */
export function parseRunTime(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const match = /^([1-9][0-9]{0,5})(s|m)$/.exec(value);
  const milliseconds = match ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS] : Number.NaN;
  if (!(milliseconds <= LONG_RUN.timeoutMs))
    throw new RunTimeRefusedError(
      'invalid_input',
      `${RUN_TIME_VARIABLE} takes whole minutes or seconds up to 35m, for example 35m. Nothing was changed.`,
    );
  return milliseconds;
}

async function installed(request: ProvisionRequest, context: ProvisionContext) {
  const c = capture(request, context);
  const files = await filesFor(c);
  try {
    const state = await readState(c, files);
    // An upgrade that is not activated yet owns the configuration; a later start applies the value.
    if (state.receipt.upgradeFence) return undefined;
    return { c, receipt: state.receipt, pending: state.pending, current: await effectiveRequest(c, files, state) };
  } finally {
    await files.close();
  }
}
function localReader(path: string) {
  return <T>(read: (db: SqlConnection) => T): T => {
    const db = new DatabaseSync(path, { readOnly: true, timeout: 100, defensive: true });
    try {
      db.exec('PRAGMA query_only=ON');
      return read(db);
    } finally {
      db.close();
    }
  };
}
/** Refused before anything is written, so removing the variable brings the installation back as it was. */
async function requireNoUnfinishedWork({ c, receipt }: NonNullable<Awaited<ReturnType<typeof installed>>>) {
  const local = join(paths(c.request.root).backendData, 'metadata.sqlite');
  const unfinished = (db: SqlConnection) => unfinishedColdWork(db, receipt.installationId);
  const work = await withColdMetadata(c, receipt, async (bound) => (bound ?? localReader(local))(unfinished));
  if (work.length)
    throw new RunTimeRefusedError(
      'upgrade_blocked',
      `${RUN_TIME_VARIABLE} was not applied because work is unfinished (${work.join(', ')}). Nothing was changed. ` +
        'Remove the variable and deploy again to start as before, let the work finish or cancel it, then set it again.',
    );
}
/** Each change gets its own time: setup's ordinary 30 s may have gone to an upgrade on start. */
const fresh = (context: ProvisionContext) => ({ ...context, deadline: performance.now() + 30_000 });

/** Finishes a raise that was interrupted, which would otherwise keep startup fenced. */
export async function resumeRunTime(request: ProvisionRequest, context: ProvisionContext): Promise<void> {
  const pending = (await installed(request, fresh(context)))?.pending;
  if (pending?.increase.resource !== 'runTime') return;
  const { operationId, increase } = pending;
  await changeInstalledCapacity({ request, operationId, increase }, fresh(context));
}

/** Whether a raise is recorded and not yet finished, which keeps startup fenced. */
export async function runTimePending(request: ProvisionRequest, context: ProvisionContext): Promise<boolean> {
  return (await installed(request, fresh(context)))?.pending !== undefined;
}

/** Raises the installation to the asked run time; nothing when it already allows it. */
export async function raiseRunTime(
  request: ProvisionRequest,
  milliseconds: number | undefined,
  context: ProvisionContext,
): Promise<'raised' | 'unchanged'> {
  if (milliseconds === undefined) return 'unchanged';
  const state = await installed(request, fresh(context));
  if (!state || state.current.agentPolicy.maxTimeoutMs >= milliseconds) return 'unchanged';
  await requireNoUnfinishedWork(state);
  const increase = { resource: 'runTime' as const, milliseconds };
  await changeInstalledCapacity({ request, operationId: randomUUID(), increase }, fresh(context));
  return 'raised';
}
