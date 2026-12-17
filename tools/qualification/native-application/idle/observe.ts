import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Run } from '@beetle/contracts/api';
import type { Fixture } from '../compose/fixture.js';
import type { automaticClient } from '../compose/public.js';
import { request } from '../../../../agent/test/container/docker.js';
import { value, pause } from '../public-api.js';
import { counts, params, presentRuntime } from '../../resources/lifecycle/observations.js';
import type { Burner } from './burner.js';
export type Client = Awaited<ReturnType<typeof automaticClient>>;

/** Consecutive polls that must all show the busy wait before the burner stops. */
export const HELD_POLLS = 4;
const BUSY_SENSOR_MS = 30_000;
const BUSY_WAIT_MS = 60_000;
const ADMISSION_MS = 60_000;

/** One poll while the host is kept busy. */
export interface BusySample {
  readonly state: string;
  readonly waiting: string;
  readonly reason: string | null;
  readonly idle: boolean | null;
  readonly engine: boolean;
  readonly work: number;
  readonly burnerRunning: boolean;
}

/**
 * `held` only for the full busy wait: the run is with the agent (`dispatching`,
 * `agent_admission`), the agent's deferral is `host_busy` (from `runtime_busy`; no sensor is
 * required, so `idle_unknown` cannot occur) and the sensor reads busy. Any start, engine or
 * target request while the burner runs, or an idle reading, is a failure, not a retry.
 */
export function busyState(sample: BusySample): 'held' | 'pending' {
  assert(sample.burnerRunning, 'Burner stopped before the busy wait was shown');
  assert(['queued', 'dispatching'].includes(sample.state), 'preferIdle run left the queue on a busy host');
  assert.equal(sample.engine, false, 'Engine container created on a busy host');
  assert.equal(sample.work, 0, 'Target work issued on a busy host');
  assert.notEqual(sample.idle, true, 'Idle sensor read idle while the burner ran');
  return sample.state === 'dispatching' &&
    sample.waiting === 'agent_admission' &&
    sample.reason === 'host_busy' &&
    sample.idle === false
    ? 'held'
    : 'pending';
}

/** After the burner stops: `admitted` once the run starts; a settled run that never started fails. */
export function quietState(state: string): 'admitted' | 'waiting' {
  assert(!['cancelled', 'errored'].includes(state), 'preferIdle run settled without starting');
  return ['active', 'finalizing', 'finished'].includes(state) ? 'admitted' : 'waiting';
}

/** The agent's idle reading from its own `/healthz` (diagnostics only); null when unmeasured or absent. */
export function healthIdle(body: string): boolean | null {
  assert(body.length <= 4096);
  const parsed = JSON.parse(body) as { sensors?: { idle?: unknown } };
  const idle = parsed.sensors?.idle;
  return typeof idle === 'boolean' ? idle : null;
}

export function agentIdle(f: Fixture): boolean | null {
  const reply = request(f.docker, {
    agent: f.agent,
    credentialFile: join(f.home, 'data/config/agent-token'),
    path: '/healthz',
    user: '1000:1000',
  });
  return healthIdle(reply.body);
}

/** Waits until the agent itself reads the host busy, so the run is created into a measured busy host. */
export async function busySensor(f: Fixture, burner: Burner) {
  const started = performance.now();
  while (performance.now() - started < BUSY_SENSOR_MS) {
    assert(burner.running(), 'Burner stopped before the sensor read busy');
    if (agentIdle(f) === false) return { busyAfterMs: Math.round(performance.now() - started) };
    await pause();
  }
  throw Error('Idle sensor never read the burned host as busy');
}

/** Requires HELD_POLLS consecutive full busy-wait polls, never a start, before the burner stops. */
export async function busyWait(f: Fixture, client: Client, run: Run, installation: string, burner: Burner) {
  const started = performance.now();
  let held = 0;
  let polls = 0;
  while (performance.now() - started < BUSY_WAIT_MS) {
    const current = value(await client.api.getRun({ params: params(run) }));
    const queue = value(await client.api.getRunQueue({ params: params(run) }));
    const sample: BusySample = {
      state: current.state,
      waiting: queue.waiting,
      reason: queue.capacityBlockReason ?? null,
      idle: agentIdle(f),
      engine: presentRuntime(f, current, installation) !== null,
      work: counts(f).work,
      burnerRunning: burner.running(),
    };
    polls++;
    held = busyState(sample) === 'held' ? held + 1 : 0;
    if (held >= HELD_POLLS)
      return {
        state: sample.state,
        waiting: sample.waiting,
        reason: sample.reason,
        idle: false,
        heldPolls: held,
        polls,
      };
    await pause();
  }
  throw Error('preferIdle run never showed the host_busy wait');
}

/** Polls until the run starts after the burner stopped; notes whether the agent read idle first. */
export async function quietAdmission(f: Fixture, client: Client, run: Run) {
  const started = performance.now();
  let idleSeen = false;
  while (performance.now() - started < ADMISSION_MS) {
    const current = value(await client.api.getRun({ params: params(run) }));
    if (quietState(current.state) === 'admitted')
      return { admittedAfterMs: Math.round(performance.now() - started), idleSeenBeforeStart: idleSeen };
    idleSeen ||= agentIdle(f) === true;
    await pause();
  }
  throw Error('preferIdle run was not admitted after the host went quiet');
}
