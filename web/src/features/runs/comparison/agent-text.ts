import type { RunComparisonItem } from '@beetle/contracts/api';
import { formatBytes } from '../../run-results/format.js';

export const NOT_RECORDED = 'Not recorded';

/** The agent as it was named when the run was dispatched. */
export function agentName({ agent }: RunComparisonItem): string {
  return agent ? agentLabel(agent) : NOT_RECORDED;
}

/** The bundled agent's stored name is just "bundled", which reads as half a phrase on its own. */
export function agentLabel({ kind, name }: { kind: string; name: string }): string {
  return kind === 'bundled' && name === 'bundled' ? 'bundled agent' : name;
}

const cpus = (millis: number) => `${millis / 1000} CPU`;

/** The daemon host's facts; a fact that was not measured is left out. */
export function hostText({ agent }: RunComparisonItem): string {
  if (!agent) return NOT_RECORDED;
  const facts = [
    agent.cpuMillis === null ? null : cpus(agent.cpuMillis),
    agent.memoryBytes === null ? null : formatBytes(agent.memoryBytes),
    agent.architecture,
    agent.operatingSystem,
    agent.dockerVersion === null ? null : `Docker ${agent.dockerVersion}`,
  ].filter(Boolean);
  return facts.length > 0 ? facts.join(', ') : NOT_RECORDED;
}

/** What Beetle reserved for the run, which it sizes itself unless asked. */
export function sizeText({ run }: RunComparisonItem): string {
  return `${cpus(run.budget.cpuMillis)}, ${formatBytes(run.budget.memoryBytes) ?? '—'}`;
}
