import { comparisonSlosMatch } from './comparison-slos.js';
import { encodeCanonicalJson } from '../../json.js';
import type { RunComparisonItem } from '../generated/types.js';
type Field = RunComparisonItem['differences']['fields'][number];
type Warning = RunComparisonItem['warnings'][number];
type Host = NonNullable<RunComparisonItem['agent']>;
const hostFacts = ['cpuMillis', 'memoryBytes', 'architecture', 'operatingSystem', 'dockerVersion'] as const;
const fields: readonly [Field, (item: RunComparisonItem) => unknown][] = [
  ['revision', (item) => item.run.revisionDigest],
  ['engine', (item) => item.run.engine],
  ['budget', (item) => item.run.budget],
  ['execution_policy', (item) => item.run.executionPolicy],
  ['target', (item) => item.environment.targetDigest],
  ['inputs', (item) => item.environment.inputsDigest],
  ['secret_bindings', (item) => item.environment.secretBindingsDigest],
  ['settings', (item) => item.run.settingsVersions],
];
/** Differences are declared evidence, not a statistical compatibility verdict. */
export function comparisonFields(baseline: RunComparisonItem, item: RunComparisonItem): Field[] {
  return fields
    .filter(([, select]) => encodeCanonicalJson(select(baseline), 8192) !== encodeCanonicalJson(select(item), 8192))
    .map(([field]) => field);
}
/** A fact as it is shown: memory to a tenth of a GiB, so a few pages' difference is not a change. */
function shown(host: Host, fact: (typeof hostFacts)[number]): unknown {
  const value = host[fact];
  return fact === 'memoryBytes' && typeof value === 'number' ? Math.round((value / 2 ** 30) * 10) : value;
}
/** A fact one of them did not record says nothing about a change. */
function hostChanged(reference: Host, host: Host): boolean {
  return hostFacts.some(
    (fact) => reference[fact] !== null && host[fact] !== null && shown(reference, fact) !== shown(host, fact),
  );
}
function agentReference(baseline: RunComparisonItem, items: readonly RunComparisonItem[]): RunComparisonItem {
  return baseline.agent ? baseline : (items.find((item) => item.agent) ?? baseline);
}
/** `reference` is the baseline, or when it recorded no agent the first run that did. */
function agentWarnings(item: RunComparisonItem, reference: RunComparisonItem): Warning[] {
  if (!item.agent) return ['agent_not_recorded'];
  if (!reference.agent) return [];
  if (reference.agent.id.toLowerCase() === item.agent.id.toLowerCase())
    return hostChanged(reference.agent, item.agent) ? ['agent_host_changed'] : [];
  const reaches = [reference.environment.targetReach, item.environment.targetReach];
  if (reaches.includes('machine_local')) return ['different_agent', 'machine_local_target'];
  return reaches.includes('private_network') ? ['different_agent', 'private_network_target'] : ['different_agent'];
}
/** What differs in how the runs were made. Recording costs the service something, so it counts. */
function setupWarnings(item: RunComparisonItem, baseline: RunComparisonItem): Warning[] {
  const left = baseline.run.budget;
  const right = item.run.budget;
  const result: Warning[] = [];
  if ((item.run.environment?.id ?? null) !== (baseline.run.environment?.id ?? null))
    result.push('different_environment');
  if (left.cpuMillis !== right.cpuMillis || left.memoryBytes !== right.memoryBytes) result.push('different_run_size');
  if (item.environment.recordings.join() !== baseline.environment.recordings.join())
    result.push('different_recordings');
  return result;
}
/** One warning policy shared by the application and semantic response checker. */
export function comparisonWarnings(
  item: RunComparisonItem,
  baseline: RunComparisonItem,
  items: readonly RunComparisonItem[],
): Warning[] {
  const where = agentWarnings(item, agentReference(baseline, items));
  const result: Warning[] = ['unknown_target_revision', 'unknown_contention', ...where];
  result.push(...setupWarnings(item, baseline));
  if (item.environment.secretVersions === 'unknown') result.push('unknown_secret_version');
  if (item.environment.targetSampler === 'disabled') result.push('target_sampler_disabled');
  if (item.result === null) result.push('missing_result');
  else if (item.result.completeness !== 'complete') result.push('partial_result');
  if (item.differences.limited) result.push('limited_config_diff');
  if (!['ready', 'not_requested'].includes(item.metric.availability)) result.push('metric_unavailable');
  if (item.metric.coverage?.complete === false) result.push('partial_metric_windows');
  return result;
}
function successful(r: NonNullable<RunComparisonItem['result']>): boolean {
  return (
    r.execution.status === 'completed' &&
    r.completeness === 'complete' &&
    r.requiredAssertions.failed === 0 &&
    r.requiredAssertions.unknown === 0 &&
    r.failedSloCount === 0
  );
}
export function comparisonResultMatches(item: RunComparisonItem): boolean {
  const r = item.result;
  if (!r) return item.run.outcome !== 'passed';
  if (item.run.outcome === 'passed' && r.outcome !== 'passed') return false;
  if (!failureDetailMatches(r) || !comparisonSlosMatch(r)) return false;
  const a = r.requiredAssertions;
  if (!Number.isSafeInteger(a.passed + a.failed + a.unknown) || a.required !== a.passed + a.failed + a.unknown)
    return false;
  switch (r.outcome) {
    case 'passed':
      return successful(r);
    case 'failed':
      return r.execution.status === 'completed';
    default:
      return true;
  }
}

function failureDetailMatches(r: NonNullable<RunComparisonItem['result']>): boolean {
  const failure = r.firstFailedSlo;
  if (
    failure &&
    (r.failedSloCount === 0 ||
      (failure.reading &&
        failure.limit &&
        (failure.reading.metric !== failure.limit.metric || failure.reading.stat !== failure.limit.stat)))
  )
    return false;
  return true;
}
