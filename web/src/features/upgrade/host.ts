import type { UpgradeHealth, UpgradeHostRecord, UpgradeStatus } from '@beetle/contracts/api';
import { formatTime } from '../run-results/format.js';
import { command } from './model.js';

type Cause = NonNullable<UpgradeHostRecord['cause']>;
type Step = NonNullable<UpgradeHostRecord['failedStep']>;
type Check = 'backend' | 'capabilities' | 'protocol' | 'authority';

/** Each cause in plain words; the code itself goes only in a details line. */
const causes: Record<Cause, string> = {
  administrator: 'An administrator rolled the upgrade back.',
  candidate_start_failed: 'The new release did not start.',
  backend_not_ready: 'The new release’s backend did not become ready within 120 seconds.',
  capabilities_unavailable: 'The new release’s agent did not report what it can run.',
  protocol_mismatch: 'The new release’s agent speaks a different runner protocol.',
  authority_mismatch: 'The new release’s agent does not hold this installation’s journal.',
  candidate_stop_failed: 'The new release could not be stopped after its check.',
  backup_invalid: 'The backup failed its seal check, so it was not restored.',
  restore_mismatch: 'The restored copy did not match the backup, so it was not swapped in.',
  images_moved: 'The images changed after the upgrade was prepared.',
};
export function causeText(cause: UpgradeHostRecord['cause']): string {
  return cause ? causes[cause] : 'The host did not record a cause.';
}

/** Each cause as a short phrase for the chain of failures; still words, not codes. */
const shortCauses: Record<Cause, string> = {
  administrator: 'rolled back by the administrator',
  candidate_start_failed: 'new release did not start',
  backend_not_ready: 'backend not ready',
  capabilities_unavailable: 'capabilities unavailable',
  protocol_mismatch: 'protocol mismatch',
  authority_mismatch: 'authority mismatch',
  candidate_stop_failed: 'new release did not stop',
  backup_invalid: 'backup invalid',
  restore_mismatch: 'restore mismatch',
  images_moved: 'images moved',
};

type Failure = NonNullable<UpgradeHostRecord['history']>[number];
/** The earlier failures a later outcome replaced; records written before history existed have none. */
export function earlierFailures(host: UpgradeHostRecord): readonly Failure[] {
  return host.history ?? [];
}

function outcomeLink(host: UpgradeHostRecord): string {
  if (host.state === 'recovery_required')
    return `${stepText(host.failedStep).toLowerCase()} failed: ${shortCause(host.cause)}`;
  return host.cause === 'administrator' ? shortCauses.administrator : 'rolled back';
}
function shortCause(cause: UpgradeHostRecord['cause']): string {
  return cause ? shortCauses[cause] : 'no cause recorded';
}

/**
 * "Health check failed: capabilities unavailable → restore mismatch → rolled back by the
 * administrator": the earlier failures, oldest first, then this outcome. Null without history.
 */
export function failureChain(host: UpgradeHostRecord): string | null {
  const [first, ...rest] = earlierFailures(host);
  if (!first) return null;
  const head = `${stepText(first.failedStep)} failed: ${shortCauses[first.cause]}`;
  return [head, ...rest.map((failure) => shortCauses[failure.cause]), outcomeLink(host)].join(' → ');
}

/** " · earlier health/capabilities_unavailable, rollback/restore_mismatch" for a details line. */
export function historyCodes(host: UpgradeHostRecord): string {
  const failures = earlierFailures(host);
  if (failures.length === 0) return '';
  return ` · earlier ${failures.map((failure) => `${failure.failedStep ?? 'none'}/${failure.cause}`).join(', ')}`;
}

/**
 * Why the installation was rolled back. An administrator's rollback after earlier failures
 * gives the first failure as the real reason.
 */
export function rollbackReason(host: UpgradeHostRecord): string {
  const first = earlierFailures(host)[0];
  if (host.cause === 'administrator' && first) {
    return `${causeText(first.cause)} An administrator then rolled the upgrade back.`;
  }
  return causeText(host.cause);
}

/** Starts the previous release from the Compose file the upgrade kept (the host tool's `restore`). */
export const RESTORE_COMMAND = 'docker compose -f docker-compose.previous.yml up -d --no-build';

const steps: Record<Step, string> = { health: 'Health check', rollback: 'Rollback', activation: 'Activation' };
export function stepText(step: UpgradeHostRecord['failedStep']): string {
  return step ? steps[step] : 'A step';
}

/** Fix forward: fix the cause, then rerun the step that failed (`rollback` for health and rollback). */
export function fixForwardCommand(step: UpgradeHostRecord['failedStep']): string {
  return command(step === 'activation' ? 'activate' : 'rollback');
}

const checkLabels: Record<Check, string> = {
  backend: 'Backend serving behind the pause',
  capabilities: 'Agent capabilities',
  protocol: 'Runner protocol',
  authority: 'Journal authority',
};
const resultLabels = { passed: 'Passed', failed: 'Failed', not_checked: 'Not checked' } as const;
export interface HealthLine {
  readonly check: Check;
  readonly label: string;
  readonly result: UpgradeHealth[Check];
  readonly text: string;
}
/** The four checks in the order the host runs them; one not reached reads "Not checked". */
export function healthLines(health: UpgradeHealth): HealthLine[] {
  return (Object.keys(checkLabels) as Check[]).map((check) => ({
    check,
    label: checkLabels[check],
    result: health[check],
    text: resultLabels[health[check]],
  }));
}
/** "Checked at 10:02 in 4.2 s". */
export function healthWhen(health: UpgradeHealth): string {
  const seconds = health.elapsedMs / 1000;
  return `Checked at ${formatTime(health.checkedAt)} in ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
}

/** "2.0.0 → 2.1.0"; an unnamed build reads "development build". */
export function releasePath(host: UpgradeHostRecord): string {
  return `${host.from ?? 'development build'} → ${host.to ?? 'development build'}`;
}

export type HostView = 'awaiting_activation' | 'activated' | 'rolled_back' | 'recovery_required' | null;
/**
 * Which host record panel the status calls for. A record of another operation than the one
 * fenced or activated in the app is old news and is not shown in that phase.
 */
export function hostView(status: UpgradeStatus): HostView {
  const host = status.host;
  if (!host) return null;
  if (host.state === 'recovery_required') return 'recovery_required';
  if (status.phase === 'open') return host.state === 'rolled_back' ? 'rolled_back' : null;
  if (status.operationId !== host.operationId) return null;
  if (status.phase === 'fenced' && host.state === 'awaiting_activation') return 'awaiting_activation';
  return status.phase === 'activated' && host.health ? 'activated' : null;
}
