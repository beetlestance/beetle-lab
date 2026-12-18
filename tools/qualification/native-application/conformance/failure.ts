import { memoryFacts } from '../bounded-load/memory.js';
import { publicParityFailure } from '../parity/failure.js';
import { record } from '../../resources/values.js';
import { publicProvisionDiagnosis } from '../soak/provision.js';
import { publicShortFailure } from '../load/failure.js';
import { publicCopyRelease } from '../copy-release/values.js';
import { publicStalled } from './stalled.js';
import { publicPoolCase } from '../copy-release/pool-values.js';
const phases = [
  'startup',
  'advanced-provision',
  'idle',
  'stream',
  'final-drain',
  'post-idle',
  'executors',
  'discovery-reached',
  'discovery-exhausted',
  'loaded',
  'memory-facts',
  'custody',
  'copy-release',
  'memory-target',
  'runs',
  'pool-verdict',
  'final',
  'slo',
  'assertion',
  'transport',
  'inputs',
  'methods-data-assertions',
  'malformed-response',
  'overflow',
  'isolated-queue',
  'settlement',
  'busy-sensor',
  'busy-wait',
  'quiet-admission',
];
function partialMemory(input: unknown) {
  try {
    return memoryFacts(input);
  } catch {
    return null;
  }
}
function resultsOf(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? record(input) : {};
}
function sourceBound(row: Record<string, unknown>, revision: string, architecture: string) {
  return (
    (row.sourceRevision ?? row.revision) === revision &&
    row.architecture === architecture &&
    (row.status === 'passed' || row.status === 'failed' || row.status === 'target-missed')
  );
}
const stages = ['bootstrap', 'write-request', 'socket-group', 'provision', 'compose-override'];
function advancedStage(input: unknown): string {
  return typeof input === 'string' && stages.includes(input) ? input : 'unavailable';
}
/** Closed failure facts only; no raw exception, path, API body or claimed partial pass. */
export function publicFailure(input: unknown, id: string, revision: string, architecture: 'amd64' | 'arm64') {
  const value = {
    id,
    status: 'failed',
    evidenceAvailable: false,
    phase: 'unavailable',
    cleanupVerified: false,
    advancedStage: 'unavailable',
    memory: null as ReturnType<typeof memoryFacts> | null,
    diagnosis: null as ReturnType<typeof publicParityFailure> | null,
    advancedFailure: null as ReturnType<typeof publicProvisionDiagnosis>,
    controlFailure: null as ReturnType<typeof publicShortFailure> | null,
    copyRelease: null as ReturnType<typeof publicCopyRelease>,
    stalled: null as ReturnType<typeof publicStalled>,
    pool: null as ReturnType<typeof publicPoolCase>,
  };
  try {
    const row = record(input);
    if (!sourceBound(row, revision, architecture)) return value;
    const results = resultsOf(row.results);
    if (id.startsWith('repeated-memory')) {
      value.memory = partialMemory(results.trials);
      value.copyRelease = publicCopyRelease(results);
    }
    if (id === 'copy-release-pool') value.pool = publicPoolCase(results);
    if (/^(?:engine-|parallel-|idle-|long-stream$|repeated-memory(?:-postgres)?$|copy-release-pool$)/.test(id))
      value.diagnosis = publicParityFailure(row.failure);
    value.stalled = publicStalled(id, results);
    if (id === 'control-rss') value.controlFailure = publicShortFailure(row, revision);
    value.advancedStage = advancedStage(results.advancedStage);
    value.advancedFailure = publicProvisionDiagnosis(results.advancedFailure);
    value.evidenceAvailable = true;
    value.cleanupVerified = row.cleanupVerified === true;
    if (typeof row.phase === 'string' && phases.includes(row.phase)) value.phase = row.phase;
  } catch {
    /* Missing or malformed evidence stays explicitly unavailable. */
  }
  return value;
}
