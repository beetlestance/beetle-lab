import { ProvisionError, UpgradeBlockedError } from '../types.js';
import type { Captured } from '../src/capture.js';
import { PrivateFiles } from '../src/files.js';
import { readReceipt } from '../src/receipt.js';
import { CandidateStopError, checkCandidate, defaultHealthTiming, diagnostic } from './health.js';
import type { CandidateStack, HealthOutcome, HealthTiming } from './health.js';
import { recordRecovery, rollbackOperation } from './rollback.js';
import type { RollbackSession } from './rollback.js';
import { writeHostRecord } from './host-record.js';
import { writeUpgradeReceipt } from './receipt.js';
import type { UpgradeReceipt } from './receipt.js';
import { agentConnection } from './steps.js';

/** What the health check needs to start this operation's candidate stack. */
export interface CandidateOperation {
  readonly operationId: string;
  /** The candidate agent image ID pinned by this operation. */
  readonly agentImage: string;
  readonly agentPort: number;
  readonly token: string;
}
export type CandidateFactory = (operation: CandidateOperation) => CandidateStack;
export interface HealthStepInput extends RollbackSession {
  readonly candidate: CandidateFactory | undefined;
  readonly timing?: HealthTiming | undefined;
}
async function selector(c: Captured) {
  const files = new PrivateFiles(c);
  try {
    await files.pin(c.request.root);
    return await readReceipt(c, files);
  } finally {
    await files.close();
  }
}
async function runCheck(input: HealthStepInput, progress: UpgradeReceipt): Promise<HealthOutcome> {
  if (!input.candidate) throw new ProvisionError('invalid_input');
  const c = input.fresh();
  const current = await selector(c);
  if (current.upgradeFence !== progress.operationId || !current.authority)
    throw new ProvisionError('recovery_required');
  const { port, token } = await agentConnection(c, current);
  const stack = input.candidate({
    operationId: progress.operationId,
    agentImage: progress.to.pins.agent,
    agentPort: port,
    token,
  });
  const expected = { journalAuthority: current.authority, installationId: progress.installationId };
  try {
    return await checkCandidate(stack, expected, input.timing ?? defaultHealthTiming);
  } catch (error) {
    // A candidate still running holds the leases and the root: no automatic way back.
    if (error instanceof CandidateStopError) {
      await recordRecovery(input, progress, 'health', 'candidate_stop_failed');
      throw new ProvisionError('recovery_required', { cause: error });
    }
    throw error;
  }
}
/**
 * A failed check stops everything and restores the exact cold backup in one operation,
 * recorded `rolling_back` first so that an interrupted restore resumes with `rollback`; it
 * ends `rolled_back` with the check's cause, then refuses `upgrade_blocked health_check,<cause>`.
 */
async function rollBackFailedCheck(
  input: HealthStepInput,
  progress: UpgradeReceipt,
  outcome: HealthOutcome,
): Promise<never> {
  const cause = outcome.cause!;
  process.stderr.write(diagnostic(outcome) + '\n');
  const failed = await writeUpgradeReceipt(input.directory, {
    ...progress,
    phase: 'rolling_back',
    health: outcome.health,
    cause,
  });
  await rollbackOperation(input, failed, cause);
  throw new UpgradeBlockedError(['health_check', cause]);
}
/**
 * After migration, with the leases released: starts the candidate behind the fence and checks
 * it within the window. Only a pass records the `health` step, writes the host record and
 * `awaiting_activation`; a rerun after a recorded pass finishes without checking again.
 */
export async function healthStep(input: HealthStepInput, progress: UpgradeReceipt): Promise<UpgradeReceipt> {
  if (!progress.steps.includes('health')) {
    const outcome = await runCheck(input, progress);
    if (outcome.cause !== null) return rollBackFailedCheck(input, progress, outcome);
    progress = await writeUpgradeReceipt(input.directory, {
      ...progress,
      steps: [...progress.steps, 'health'],
      health: outcome.health,
    });
  }
  await writeHostRecord(input.request.root, input.directory, progress, {
    state: 'awaiting_activation',
    health: progress.health ?? null,
  });
  return writeUpgradeReceipt(input.directory, { ...progress, phase: 'awaiting_activation' });
}
