/** Failure projection: fixed phase, step and diagnosis members only; it can never report passed. */
import assert from 'node:assert/strict';
import { nativeFailureCodes } from '../compose/failure.js';
import { stoppedCaseIds } from './cases.js';

const phases = ['startup', ...stoppedCaseIds, 'reaper', 'deletion', 'custody'];
const steps = [
  'active',
  'checkpoints',
  'live-reads',
  'engine-kill',
  'fault',
  'fault-window',
  'settle',
  'read',
  'apply',
  'complete',
  'withdrawn',
];
const files = ['smoke', 'upgrade', 'fixture', 'public', 'public-api', 'evidence'];
function row(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}
function member(input: unknown, allowed: readonly string[]): string | null {
  return typeof input === 'string' && allowed.includes(input) ? input : null;
}
function small(input: unknown): number | null {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 && input <= 999999 ? input : null;
}

function diagnosis(input: unknown) {
  const value = row(input);
  const site = row(value.site);
  const file = member(site.file, files);
  return {
    code: member(value.code, [...nativeFailureCodes]) ?? 'internal',
    publicStatus: small(value.publicStatus),
    site: file && small(site.line) && small(site.column) ? { file, line: site.line, column: site.column } : null,
  };
}

export function publicStoppedFailure(input: unknown, expectedRevision: string) {
  assert(/^[a-f0-9]{40}$/.test(expectedRevision));
  const source = row(input);
  const results = row(source.results);
  const rows = Array.isArray(results.cases) ? results.cases.slice(0, stoppedCaseIds.length).map(row) : [];
  return {
    format: 'beetle-stopped-runs',
    version: 1,
    scope: 'packaged-stopped-runs',
    status: 'failed',
    sourceRevision: source.sourceRevision === expectedRevision ? expectedRevision : null,
    architecture: member(source.architecture, ['amd64', 'arm64']),
    harnessNode:
      typeof source.harnessNode === 'string' && /^v24\.[0-9]+\.[0-9]+$/.test(source.harnessNode)
        ? source.harnessNode
        : null,
    phase: member(source.phase, phases),
    rawStatus: member(source.status, ['passed', 'failed']),
    cleanupVerified: source.cleanupVerified === true,
    diagnosis: diagnosis(results.failure),
    cases: rows.map((value) => ({
      id: member(value.id, stoppedCaseIds),
      step: member(value.step, steps),
      historyStatus: small(row(value.history).status),
    })),
    deletionStep: member(row(results.deletion).step, steps),
    limits: ['Failed or incomplete stopped-run qualification; no qualification claim'],
  };
}
