import type { Candidate } from './types.js';

/**
 * Decision 066: the agent CPU one more run's output guard watch costs. A full 256-entry tree scan
 * takes about 22 ms of CPU at the agent's one CPU (64 idle watches: 1.14–1.42 s between scans,
 * docs/evidence/guard-freshness-7e3f0534 and guard-pacing-921eedb0); at the guard's 250 ms interval
 * that is 89 millicores, rounded up to 125 to cover the run's share of staging and collection.
 */
export const GUARD_WATCH_CPU_MILLIS = 125;
/** The agent service's own CPU limit (`cpus: 1` in docker-compose.yml and compose.rewrite.yml). */
export const AGENT_CPU_MILLIS = 1000;

/** One run's estimated CPU: the engine's share of the runtime pool and its share of the agent. */
export interface CpuEstimate {
  /** The engine container's CPU limit from the run input: k6 and its wrapper can never use more. */
  readonly engineMillis: number;
  /** One output guard watch on the agent service. */
  readonly agentMillis: number;
}

/**
 * Conservative by construction: the engine share is the declared CPU limit (the Offer budget,
 * which Docker enforces as NanoCpus), never a lower figure inferred from VUs or arrival rate, whose
 * CPU per VU depends on the target's latency and the script; the guard share is the measured scan
 * cost rounded up. Recovered and legacy reservations are estimated the same way.
 */
export function estimateCpu(run: Pick<Candidate, 'resources'>): CpuEstimate {
  return { engineMillis: run.resources.cpuMillis, agentMillis: GUARD_WATCH_CPU_MILLIS };
}

/** Whether one more run's guard watch fits beside the charged runs on the agent's CPUs. */
export function agentCpuFits(
  charged: readonly Pick<Candidate, 'resources'>[],
  candidate: Pick<Candidate, 'resources'>,
  agentCpuMillis: number = AGENT_CPU_MILLIS,
): boolean {
  const used = charged.reduce((sum, run) => sum + estimateCpu(run).agentMillis, 0);
  return used + estimateCpu(candidate).agentMillis <= agentCpuMillis;
}
