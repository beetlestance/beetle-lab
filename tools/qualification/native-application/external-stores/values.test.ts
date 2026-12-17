import { expect, it } from 'vitest';
import { closedFacts, externalS3Cases, profileVerdict, publicOutcome } from './values.js';
import type { CaseResults } from './values.js';

const passed = { status: 'passed' as const, seconds: 1, facts: {} };
const all = (): CaseResults => Object.fromEntries(externalS3Cases.map((name) => [name, passed]));

it('passes only when every case passed and cleanup was verified', () => {
  expect(profileVerdict(all(), true)).toBe('passed');
  expect(profileVerdict(all(), false)).toBe('failed');
  const { 'move-to-local': _missing, ...partial } = all();
  void _missing;
  expect(profileVerdict(partial, true)).toBe('failed');
  expect(profileVerdict({ ...all(), 'start-store-down': { ...passed, status: 'failed' } }, true)).toBe('failed');
  // The bound upgrade is required: a failed rollback case fails the profile.
  expect(profileVerdict({ ...all(), 'bound-upgrade-rollback': { ...passed, status: 'failed' } }, true)).toBe('failed');
});

it('keeps only short closed facts', () => {
  expect(
    closedFacts({
      artefacts: 8,
      detectedMs: 1234.56,
      stall: 'object_store_unreachable',
      reachable: true,
      none: null,
      path: '/home/runner/secret',
      Upper: 1,
      error: 'Error: boom at line',
      huge: Number.MAX_VALUE,
    }),
  ).toEqual({ artefacts: 8, detectedMs: 1234.6, stall: 'object_store_unreachable', reachable: true, none: null });
});

it('projects every case in order, not_run for the ones never reached', () => {
  const outcome = publicOutcome({
    results: { 'fresh-install': { ...passed, facts: { artefacts: 8 } } },
    cleanupVerified: true,
    phase: 'publication-outage',
    sourceRevision: 'a'.repeat(40),
    architecture: 'amd64',
  });
  expect(outcome.status).toBe('failed');
  expect(outcome.cases.map((entry) => entry.name)).toEqual([...externalS3Cases]);
  expect(outcome.cases.slice(-2).map((entry) => entry.name)).toEqual(['bound-upgrade-rollback', 'bound-upgrade']);
  expect(outcome.cases[0]).toEqual({ name: 'fresh-install', status: 'passed', seconds: 1, facts: { artefacts: 8 } });
  expect(outcome.cases[1]).toEqual({ name: 'publication-outage', status: 'not_run', seconds: null, facts: {} });
  expect(publicOutcome({ ...outcomeInput(), architecture: 'arm64', sourceRevision: 'HEAD' })).toMatchObject({
    architecture: null,
    sourceRevision: null,
  });
});
function outcomeInput() {
  return {
    results: all(),
    cleanupVerified: true,
    phase: 'cleanup',
    sourceRevision: 'b'.repeat(40),
    architecture: 'amd64',
  };
}
