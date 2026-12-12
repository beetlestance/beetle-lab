import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { checkCandidate, evaluateRound, probeCandidate } from '../upgrade/health.js';
import type { HealthTiming, ProbeRound, RunningCandidate } from '../upgrade/health.js';
import { readUpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { code, setup, snapshot } from './upgrade-fixture.js';

const expected = {
  journalAuthority: '33333333-3333-4333-8333-333333333333',
  installationId: '00000000-0000-4000-8000-000000000010',
};
const capabilities = JSON.parse(await readFile('contracts/fixtures/valid/capabilities.json', 'utf8')) as Record<
  string,
  unknown
>;
const passing: ProbeRound = {
  backendRunning: true,
  agentRunning: true,
  readiness: { status: 503, body: { status: 'not_ready', reason: 'upgrade_pending' } },
  agentHealth: { status: 200, body: { status: 'ok', storage: 'ready' } },
  capabilities: { status: 200, body: capabilities },
};
/** A clock that only moves when the check sleeps. */
function clock(timeoutMs = 120_000, intervalMs = 2_000): HealthTiming & { readonly slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    timeoutMs,
    intervalMs,
    now: () => now,
    sleep: async (ms) => {
      slept.push(ms);
      now += ms;
    },
    slept,
  };
}
function scripted(rounds: (index: number) => ProbeRound) {
  let index = 0;
  const calls = { probes: 0, stops: 0 };
  const candidate: RunningCandidate = {
    probe: async () => {
      calls.probes += 1;
      return rounds(index++);
    },
    stop: async () => {
      calls.stops += 1;
    },
  };
  return { candidate, calls };
}

it('checks in dependency order and names the first failure', () => {
  expect(evaluateRound(passing, expected)).toMatchObject({ cause: null });
  const ready = { ...passing, readiness: { status: 200, body: { status: 'ready', reason: null } } };
  expect(evaluateRound(ready, expected)).toMatchObject({
    cause: 'backend_not_ready',
    final: false,
    checks: { backend: 'failed', capabilities: 'not_checked', protocol: 'not_checked', authority: 'not_checked' },
  });
  const gap = { ...passing, agentHealth: { status: 503, body: { status: 'unavailable', capabilities: 'x' } } };
  expect(evaluateRound(gap, expected)).toMatchObject({ cause: 'capabilities_unavailable', final: false });
  expect(evaluateRound({ ...gap, agentRunning: false }, expected)).toMatchObject({ final: true });
  const other = { ...capabilities, protocolVersion: '2.0' };
  expect(evaluateRound({ ...passing, capabilities: { status: 200, body: other } }, expected)).toMatchObject({
    cause: 'protocol_mismatch',
    final: true,
    checks: { backend: 'passed', capabilities: 'passed', protocol: 'failed', authority: 'not_checked' },
  });
  const foreign = { ...expected, journalAuthority: '44444444-4444-4444-8444-444444444444' };
  expect(evaluateRound(passing, foreign)).toMatchObject({ cause: 'authority_mismatch', final: true });
  expect(evaluateRound(passing, { ...expected, installationId: foreign.journalAuthority })).toMatchObject({
    cause: 'authority_mismatch',
  });
});

it('waits for a starting candidate within the window, then records the elapsed time', async () => {
  const timing = clock();
  const starting = { ...passing, readiness: null, capabilities: null, agentHealth: null };
  const { candidate } = scripted((index) => (index < 5 ? starting : passing));
  const outcome = await probeCandidate(candidate, expected, timing);
  expect(outcome.cause).toBeNull();
  expect(outcome.health).toMatchObject({ result: 'passed', elapsedMs: 10_000, backend: 'passed', authority: 'passed' });
  expect(timing.slept).toEqual([2000, 2000, 2000, 2000, 2000]);
});

it('fails at the end of the window, and at once on a final failure', async () => {
  const timing = clock(120_000, 2_000);
  const slow = scripted(() => ({ ...passing, agentHealth: null }));
  const late = await probeCandidate(slow.candidate, expected, timing);
  expect(late).toMatchObject({ cause: 'capabilities_unavailable', health: { result: 'failed', elapsedMs: 120_000 } });
  expect(slow.calls.probes).toBe(61);
  const exited = scripted(() => ({ ...passing, backendRunning: false, readiness: null }));
  const early = await probeCandidate(exited.candidate, expected, clock());
  expect(early).toMatchObject({ cause: 'backend_not_ready', health: { elapsedMs: 0 } });
  expect(exited.calls.probes).toBe(1);
});

it('always stops the candidate, and names a candidate that cannot start', async () => {
  const { candidate, calls } = scripted(() => passing);
  expect((await checkCandidate({ start: async () => candidate }, expected, clock())).cause).toBeNull();
  expect(calls.stops).toBe(1);
  const refused = await checkCandidate(
    {
      start: async () => {
        throw new Error('synthetic create failure');
      },
    },
    expected,
    clock(),
  );
  expect(refused).toMatchObject({
    cause: 'candidate_start_failed',
    health: { result: 'failed', backend: 'failed', capabilities: 'not_checked' },
  });
  const broken = scripted(() => {
    throw new Error('synthetic probe failure');
  });
  await expect(checkCandidate({ start: async () => broken.candidate }, expected, clock())).rejects.toThrow('probe');
  expect(broken.calls.stops).toBe(1);
});

it('records the passed check in the receipt and the host record before awaiting activation', async () => {
  const e = await setup();
  e.movePins();
  const result = await e.run('prepare');
  expect(result).toMatchObject({ status: 'awaiting_activation' });
  expect(e.candidate.starts).toBe(1);
  expect(e.candidate.stops).toBe(1);
  expect(e.candidate.operations[0]).toMatchObject({ operationId: result.operationId, agentPort: 4312 });
  expect(e.candidate.operations[0]!.token).toMatch(/^[A-Za-z0-9_-]{43,128}$/u);
  const record = await readUpgradeHostRecord(e.installed.paths.backendData);
  expect(record?.health).toMatchObject({ result: 'passed', backend: 'passed', authority: 'passed' });
  // A rerun once awaiting activation does not check again.
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
  expect(e.candidate.starts).toBe(1);
});

it('rolls a candidate that fails its check back to the exact backup, with the cause', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  e.movePins();
  e.candidate.round = (base) => ({ ...base, capabilities: { status: 503, body: null } });
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:health_check,capabilities_unavailable');
  expect(e.candidate.stops).toBe(1);
  expect(await e.run('status')).toMatchObject({
    status: 'rolled_back',
    cause: 'capabilities_unavailable',
    health: { result: 'failed', backend: 'passed', capabilities: 'failed', protocol: 'not_checked' },
  });
  expect(await snapshot(e.root)).toEqual(before);
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'rolled_back',
    cause: 'capabilities_unavailable',
    failedStep: null,
    health: { result: 'failed' },
    history: [],
  });
  expect(await e.run('status')).not.toHaveProperty('history');
  expect(await code(e.run('activate'))).toBe('upgrade_blocked:not_awaiting_activation');
  // A corrected candidate is prepared as a new operation.
  delete e.candidate.round;
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
  expect(e.candidate.starts).toBe(2);
});

it('records recovery_required when the candidate cannot be stopped, and recovers with rollback', async () => {
  const e = await setup();
  const before = await snapshot(e.root);
  e.movePins();
  e.candidate.stop = async () => {
    throw new Error('synthetic stop failure');
  };
  expect(await code(e.run('prepare'))).toBe('recovery_required');
  expect(await e.run('status')).toMatchObject({
    status: 'recovery_required',
    failedStep: 'health',
    cause: 'candidate_stop_failed',
  });
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'recovery_required',
    failedStep: 'health',
    cause: 'candidate_stop_failed',
  });
  // Sticky: prepare refuses until the failed step is fixed forward.
  expect(await code(e.run('prepare'))).toBe('upgrade_blocked:recovery_required');
  expect(await code(e.run('activate'))).toBe('upgrade_blocked:not_awaiting_activation');
  // Once the operator has stopped the stack, the administrator's rollback restores the backup.
  delete e.candidate.stop;
  // The failure it recovers from stays in the history, in the receipt and the host record.
  const history = [{ state: 'recovery_required', cause: 'candidate_stop_failed', failedStep: 'health' }];
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', cause: 'administrator', history });
  expect(await snapshot(e.root)).toEqual(before);
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'rolled_back',
    cause: 'administrator',
    failedStep: null,
    history,
  });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', history });
});

it('records the administrator as the cause of a requested rollback', async () => {
  const e = await setup();
  e.movePins();
  expect(await e.run('prepare')).toMatchObject({ status: 'awaiting_activation' });
  expect(await e.run('rollback')).toMatchObject({ status: 'rolled_back', cause: 'administrator' });
  expect(await readUpgradeHostRecord(e.installed.paths.backendData)).toMatchObject({
    state: 'rolled_back',
    cause: 'administrator',
    health: { result: 'passed' },
  });
});
