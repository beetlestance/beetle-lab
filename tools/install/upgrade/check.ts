import { ProvisionError, UpgradeBlockedError } from '../types.js';
import type { Captured } from '../src/capture.js';
import { PrivateFiles } from '../src/files.js';
import { readReceipt } from '../src/receipt.js';
import { checkCandidate, defaultHealthTiming, diagnostic } from './health.js';
import type { CandidateStack, HealthTiming } from './health.js';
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
export interface HealthStepInput {
  readonly directory: string;
  readonly fresh: () => Captured;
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
/**
 * After migration, with the leases released: starts the candidate behind the fence and checks
 * it within the window. Only a pass records the `health` step, writes the host record and
 * `awaiting_activation`; a rerun after a recorded pass finishes without checking again.
 */
export async function healthStep(input: HealthStepInput, progress: UpgradeReceipt): Promise<UpgradeReceipt> {
  if (!progress.steps.includes('health')) {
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
    const outcome = await checkCandidate(stack, expected, input.timing ?? defaultHealthTiming);
    if (outcome.cause !== null) {
      process.stderr.write(diagnostic(outcome) + '\n');
      await writeUpgradeReceipt(input.directory, { ...progress, health: outcome.health });
      throw new UpgradeBlockedError(['health_check', outcome.cause]);
    }
    progress = await writeUpgradeReceipt(input.directory, {
      ...progress,
      steps: [...progress.steps, 'health'],
      health: outcome.health,
    });
  }
  const root = input.fresh().request.root;
  await writeHostRecord(root, input.directory, progress, {
    state: 'awaiting_activation',
    health: progress.health ?? null,
  });
  return writeUpgradeReceipt(input.directory, { ...progress, phase: 'awaiting_activation' });
}
