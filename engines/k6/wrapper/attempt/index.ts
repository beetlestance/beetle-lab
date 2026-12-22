import { runAttempt } from './attempt.js';
import { productionPorts } from './ports.js';
import type { AttemptPorts } from './ports.js';
import type { StagedK6Options, StagedK6Receipt } from './types.js';
export type { StagedK6Options, StagedK6Receipt, AttemptReason, Quiescence } from './types.js';

/** Where live frames go; the reporting engine replaces the tmpfs mailbox with a stream. */
export type LiveFrameChannel = Pick<AttemptPorts, 'openMailbox'>;
/** Runs exactly one admitted staged attempt, awaiting all original owned cleanup. */
export function runStagedK6(options: StagedK6Options, channel: LiveFrameChannel = {}): Promise<StagedK6Receipt> {
  return runAttempt(
    options,
    channel.openMailbox ? { ...productionPorts, openMailbox: channel.openMailbox } : productionPorts,
  );
}
