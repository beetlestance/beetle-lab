import { expect, it } from 'vitest';
import { profileVerdict, publicOutcome } from '../external-stores/values.js';
import { externalPostgres, externalPostgresCases } from './values.js';

const passed = { status: 'passed' as const, seconds: 1, facts: {} };
const all = () => Object.fromEntries(externalPostgresCases.map((name) => [name, passed]));

it('passes external-postgres only when its own six cases passed and cleanup was verified', () => {
  expect(profileVerdict(all(), true, externalPostgresCases)).toBe('passed');
  expect(profileVerdict(all(), false, externalPostgresCases)).toBe('failed');
  expect(
    profileVerdict({ ...all(), 'database-outage': { ...passed, status: 'failed' } }, true, externalPostgresCases),
  ).toBe('failed');
  // The bound upgrade is part of the verdict: four passed cases without it fail.
  const { 'bound-upgrade': _missing, ...withoutUpgrade } = all();
  void _missing;
  expect(profileVerdict(withoutUpgrade, true, externalPostgresCases)).toBe('failed');
  // The external-s3 cases are not this profile's: passing only them fails.
  expect(profileVerdict({ 'fresh-install': passed }, true, externalPostgresCases)).toBe('failed');
});

it('projects the profile name, a closed server token and every case in order', () => {
  const outcome = publicOutcome(
    {
      results: { 'fresh-install': passed },
      cleanupVerified: true,
      phase: 'database-outage',
      sourceRevision: 'c'.repeat(40),
      architecture: 'amd64',
    },
    externalPostgres,
  );
  expect(outcome).toMatchObject({
    profile: 'external-postgres',
    status: 'failed',
    phase: 'database-outage',
    server: 'postgres-ffa9a6909478',
  });
  expect(outcome.cases.map((entry) => [entry.name, entry.status])).toEqual([
    ['fresh-install', 'passed'],
    ['database-outage', 'not_run'],
    ['move-to-local', 'not_run'],
    ['move-to-postgres', 'not_run'],
    ['bound-upgrade-rollback', 'not_run'],
    ['bound-upgrade', 'not_run'],
  ]);
});
