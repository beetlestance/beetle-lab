/** set_capacity: the Settings page's one action, over the same public reads and changes. */
import { applyCapacity, LabCallError, value } from '@beetle/contracts/api/caller';
import type { CapacityOutcome, LabClient, PoolAmounts } from '@beetle/contracts/api/caller';
import { str, ToolRefusal } from './tool.js';
import type { Args } from './tool.js';

/** Each step is its own change, so it needs its own request ID; deriving it keeps a repeated call safe. */
function stepId(requestId: string, step: string): string {
  if (step.startsWith('agent')) return requestId;
  const last = (Number.parseInt(requestId.slice(-1), 16) ^ 1).toString(16);
  return `${requestId.slice(0, -1)}${last}`;
}

type Queued = readonly PoolAmounts[];
/** Queued runs and exports that fit the saved pool now and would not fit the new one. */
const outgrown = (queued: Queued, saved: PoolAmounts, next: PoolAmounts) =>
  queued.filter(
    (row) =>
      row.cpuMillis <= saved.cpuMillis &&
      row.memoryBytes <= saved.memoryBytes &&
      (row.cpuMillis > next.cpuMillis || row.memoryBytes > next.memoryBytes),
  ).length;

function answer(outcome: CapacityOutcome) {
  if (outcome.kind === 'applied') return outcome.pool;
  if (outcome.kind === 'receipt')
    throw new ToolRefusal(
      `The agent did not apply the new pool (${outcome.receipt.reason ?? outcome.receipt.state}); nothing was saved`,
    );
  const { kind, status, protocol } = outcome.failure;
  throw new LabCallError({ kind, status, error: protocol });
}

export async function setCapacity(lab: LabClient, args: Args) {
  const pool = { cpuMillis: args.cpuMillis as number, memoryBytes: args.memoryBytes as number };
  const settings = await value(lab.api.getInstallationSettings({}));
  const status = await value(lab.api.getInstallationStatus({}));
  const saved = settings.values.pool;
  const done = saved.cpuMillis === pool.cpuMillis && saved.memoryBytes === pool.memoryBytes;
  // A repeated call after success finds the values saved already, whatever the version is now.
  if (!done && settings.version !== args.expectedVersion)
    throw new ToolRefusal(
      `Settings are at version ${settings.version}, not ${String(args.expectedVersion)}; read them again`,
    );
  const { policy, queuedReservations } = status.pool;
  if (!policy) throw new ToolRefusal('The agent has not reported its pool yet; try again shortly');
  const queuedToCancel = outgrown(queuedReservations ?? [], saved, pool);
  const requestId = (step: string) => stepId(str(args, 'requestId'), step);
  const applied = answer(await applyCapacity({ api: lab.api, settings, policy, pool, requestId }));
  return { pool: applied, queuedThatNoLongerFit: queuedToCancel };
}
