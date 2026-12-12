import { validate } from '@beetle/contracts';
import type { UpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';

export type UpgradeHealth = NonNullable<UpgradeHostRecord['health']>;
type Check = UpgradeHealth['backend'];
export type HealthCause =
  | 'candidate_start_failed'
  | 'backend_not_ready'
  | 'capabilities_unavailable'
  | 'protocol_mismatch'
  | 'authority_mismatch';
/** One bounded HTTP reply: status and parsed JSON body (null when absent or not JSON). */
export interface ProbeReply {
  readonly status: number;
  readonly body: unknown;
}
/** What one probe round saw; null where a listener did not answer. */
export interface ProbeRound {
  readonly backendRunning: boolean;
  readonly agentRunning: boolean;
  readonly readiness: ProbeReply | null;
  readonly agentHealth: ProbeReply | null;
  readonly capabilities: ProbeReply | null;
}
/** The candidate stack started behind the fence; `stop` stops and removes everything it started. */
export interface RunningCandidate {
  probe(): Promise<ProbeRound>;
  stop(): Promise<void>;
}
export interface CandidateStack {
  start(): Promise<RunningCandidate>;
}
export interface HealthTiming {
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}
export const defaultHealthTiming: HealthTiming = Object.freeze({
  timeoutMs: 120_000,
  intervalMs: 2_000,
  now: () => performance.now(),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
});
/** What the candidate must prove: the Journal authority and installation it was prepared for. */
export interface HealthExpectation {
  readonly journalAuthority: string;
  readonly installationId: string;
}
export const RUNNER_PROTOCOL = '1.0';
export interface HealthOutcome {
  readonly health: UpgradeHealth;
  readonly cause: HealthCause | null;
  /** The last round seen, for one bounded diagnostic line; absent when nothing started. */
  readonly last?: ProbeRound;
}
interface Verdict {
  readonly checks: Pick<UpgradeHealth, 'backend' | 'capabilities' | 'protocol' | 'authority'>;
  readonly cause: HealthCause | null;
  /** A failure that waiting cannot change: a stopped container or a mismatched agent. */
  readonly final: boolean;
}
const order = ['backend', 'capabilities', 'protocol', 'authority'] as const;
function verdict(failed: (typeof order)[number] | null, cause: HealthCause | null, final: boolean): Verdict {
  const at = failed === null ? order.length : order.indexOf(failed);
  const checks = Object.fromEntries(
    order.map((name, index) => [name, index < at ? 'passed' : index === at ? 'failed' : 'not_checked']),
  ) as Record<(typeof order)[number], Check>;
  return { checks, cause, final };
}
/** Fenced readiness: serving reads but refusing new work until activation. */
function fencedReady(reply: ProbeReply | null): boolean {
  const body = reply?.body as { status?: unknown; reason?: unknown } | null | undefined;
  return reply?.status === 503 && body?.status === 'not_ready' && body.reason === 'upgrade_pending';
}
/** The agent's own health, which also reports a lasting capability gap, and a 200 capabilities reply. */
function agentAvailable(round: ProbeRound): boolean {
  const health = round.agentHealth?.body as { status?: unknown } | null | undefined;
  return round.agentHealth?.status === 200 && health?.status === 'ok' && round.capabilities?.status === 200;
}
/** Pure evaluation of one round, in dependency order; checks after the first failure are not reached. */
export function evaluateRound(round: ProbeRound, expected: HealthExpectation): Verdict {
  if (!fencedReady(round.readiness)) return verdict('backend', 'backend_not_ready', !round.backendRunning);
  if (!agentAvailable(round)) return verdict('capabilities', 'capabilities_unavailable', !round.agentRunning);
  const checked = validate('Capabilities', round.capabilities!.body);
  if (!checked.ok) return verdict('protocol', 'protocol_mismatch', true);
  const capabilities = checked.value;
  if (capabilities.protocolVersion !== RUNNER_PROTOCOL || !capabilities.protocolVersions.includes(RUNNER_PROTOCOL))
    return verdict('protocol', 'protocol_mismatch', true);
  if (
    capabilities.journalAuthority !== expected.journalAuthority ||
    capabilities.observation.installationId !== expected.installationId
  )
    return verdict('authority', 'authority_mismatch', true);
  return verdict(null, null, false);
}
function result(started: number, timing: HealthTiming, at: Date, v: Verdict): HealthOutcome {
  const elapsedMs = Math.min(600_000, Math.max(0, Math.round(timing.now() - started)));
  return {
    health: { result: v.cause === null ? 'passed' : 'failed', checkedAt: at.toISOString(), elapsedMs, ...v.checks },
    cause: v.cause,
  };
}
/**
 * Probes the started candidate until every check passes, a failure is final or the window
 * (120 s by default) closes; the last round is the result. The caller stops the candidate.
 */
export async function probeCandidate(
  candidate: RunningCandidate,
  expected: HealthExpectation,
  timing: HealthTiming = defaultHealthTiming,
  started: number = timing.now(),
): Promise<HealthOutcome> {
  for (;;) {
    const round = await candidate.probe();
    const current = evaluateRound(round, expected);
    const closed = timing.now() - started >= timing.timeoutMs;
    if (current.cause === null || current.final || closed)
      return { ...result(started, timing, new Date(), current), last: round };
    await timing.sleep(Math.min(timing.intervalMs, Math.max(0, timing.timeoutMs - (timing.now() - started))));
  }
}
const fixed = (reply: ProbeReply | null | undefined, key: string): string | null => {
  const value = (reply?.body as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === 'string' && /^[a-z_]{1,32}$/u.test(value) ? value : null;
};
/** One bounded line naming what the candidate answered: statuses and fixed reasons, no bodies. */
export function diagnostic(outcome: HealthOutcome): string {
  const last: Partial<ProbeRound> = outcome.last ?? {};
  return JSON.stringify({
    event: 'upgrade_health_failed',
    cause: outcome.cause,
    backend: { running: last.backendRunning, status: last.readiness?.status, reason: fixed(last.readiness, 'reason') },
    agent: {
      running: last.agentRunning,
      health: last.agentHealth?.status,
      gap: fixed(last.agentHealth, 'capabilities'),
      capabilities: last.capabilities?.status,
    },
  });
}
/** The candidate could not be stopped and removed: nothing may restore under its feet. */
export class CandidateStopError extends Error {
  constructor(cause: unknown) {
    super('Candidate stack not stopped', { cause });
    this.name = 'CandidateStopError';
  }
}
/**
 * Starts the candidate behind the fence, probes it and always stops it, so the stack the
 * caller rolls back or leaves awaiting activation is stopped. A candidate that cannot be
 * started is `candidate_start_failed`; a failure to stop it propagates.
 */
export async function checkCandidate(
  stack: CandidateStack,
  expected: HealthExpectation,
  timing: HealthTiming = defaultHealthTiming,
): Promise<HealthOutcome> {
  const started = timing.now();
  let running: RunningCandidate;
  try {
    running = await stack.start();
  } catch {
    return {
      health: { ...result(started, timing, new Date(), verdict('backend', null, true)).health, result: 'failed' },
      cause: 'candidate_start_failed',
    };
  }
  try {
    return await probeCandidate(running, expected, timing, started);
  } finally {
    await running.stop().catch((cause: unknown) => {
      throw new CandidateStopError(cause);
    });
  }
}
