/** Owned native effects: the engine container, its output root and the control services. */
import assert from 'node:assert/strict';
import { join, normalize } from 'node:path';
import type { Run } from '@beetle/contracts/api';
import type { Fixture } from '../compose/fixture.js';
import { readReadyPublic } from '../compose/public.js';
import type { automaticSession } from '../compose/public.js';
import { pause } from '../public-api.js';
import { record } from '../../resources/values.js';
import { presentRuntime, runningRuntime } from '../../resources/lifecycle/observations.js';
import { recoveredAgent } from '../../resources/lifecycle/readiness.js';
import type { StoppedService } from './cases.js';
import { FOREIGN_ATTEMPT, outputProgram } from './output-program.js';

export interface Engine {
  readonly id: string;
  readonly user: string;
  readonly root: string;
}

/** The running original and the host path of its `/beetle/output` subpath in the data volume. */
export async function runningEngine(f: Fixture, run: Run, installation: string): Promise<Engine> {
  const deadline = performance.now() + 60000;
  for (let n = 0; n < 240 && performance.now() < deadline; n++) {
    const original = runningRuntime(f, run, installation);
    if (original) return engineRoot(f, original.id);
    await pause();
  }
  throw Error('Running original not observed within budget');
}

function engineRoot(f: Fixture, id: string): Engine {
  const rows = f.docker.json<unknown[]>(['inspect', id]);
  assert.equal(rows.length, 1);
  const row = record(rows[0]);
  const user = record(row.Config).User;
  assert(typeof user === 'string' && /^[0-9]{1,6}:[0-9]{1,6}$/.test(user) && !user.startsWith('0:'));
  const mounts = record(row.HostConfig).Mounts;
  assert(Array.isArray(mounts) && mounts.length <= 16);
  const outputs = mounts.map(record).filter((mount) => mount.Target === '/beetle/output');
  assert.equal(outputs.length, 1);
  const output = outputs[0]!;
  assert.equal(output.Type, 'volume');
  assert.equal(output.Source, f.dataVolume);
  assert.notEqual(output.ReadOnly, true);
  const subpath = record(output.VolumeOptions).Subpath;
  assert(typeof subpath === 'string' && /^data\/agent\/staging\/[A-Za-z0-9._/-]{1,256}\/output$/.test(subpath));
  assert(normalize(subpath) === subpath && !subpath.split('/').includes('..'));
  return { id, user, root: join(f.home, subpath) };
}

/** SIGKILL the original from outside, then capture its exit before decision 039's reaper removes it. */
export async function killEngine(f: Fixture, run: Run, installation: string, engine: Engine) {
  f.docker.run(['kill', '--signal', 'KILL', engine.id]);
  const deadline = performance.now() + 30000;
  for (let n = 0; n < 120 && performance.now() < deadline; n++) {
    const original = presentRuntime(f, run, installation);
    assert(original, 'Original removed before its exit was observed');
    assert.equal(original.id, engine.id);
    if (original.state.Running !== true) {
      assert.equal(original.state.OOMKilled, false);
      assert.equal(original.state.ExitCode, 137);
      return 137;
    }
    await pause();
  }
  throw Error('Killed original did not exit within budget');
}

/** Capped, networkless helper as the engine UID; the output root is its only mount. */
export function outputEffect(f: Fixture, installation: string, engine: Engine, op: string) {
  const text = f.docker.run([
    ...['run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--user', engine.user],
    ...['--label', `dev.beetle.installation=${installation}`, '--cpus', '0.5', '--memory', '128m'],
    ...['--pids-limit', '32', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true'],
    ...['--mount', `type=bind,source=${engine.root},target=${engine.root}`, '--entrypoint', 'node'],
    ...[f.images.backend!, '-e', outputProgram, op, engine.root, FOREIGN_ATTEMPT],
  ]);
  assert(Buffer.byteLength(text) <= 16384);
  return record(JSON.parse(text) as unknown);
}

function serviceId(f: Fixture, kind: StoppedService): string {
  const id = f.compose('ps', '--all', '-q', kind);
  assert.match(id, /^[a-f0-9]{64}$/);
  const row = record(f.docker.json<unknown[]>(['inspect', id])[0]);
  assert.equal(row.Image, f.imageIds[kind]);
  assert.equal(record(record(row.Config).Labels)['com.docker.compose.project'], f.project);
  return id;
}

/** A hard stop that Docker's restart policy does not undo: SIGKILL through `docker stop`. */
export function halt(f: Fixture, kind: StoppedService): void {
  const id = serviceId(f, kind);
  f.docker.run(['stop', '--signal', 'KILL', '--time', '0', id]);
  const state = record(record(f.docker.json<unknown[]>(['inspect', id])[0]).State);
  assert.equal(state.Running, false);
}

type Session = Awaited<ReturnType<typeof automaticSession>>;

/** Restart the same stopped service container and wait for its own readiness. */
export async function resume(f: Fixture, kind: StoppedService, installation: string, session: Session) {
  const id = serviceId(f, kind);
  const started = performance.now();
  f.docker.run(['start', id]);
  if (kind === 'backend') {
    await readReadyPublic((signal) => session.api.getBrowserSession({ signal }));
    return Math.ceil(performance.now() - started);
  }
  const deadline = performance.now() + 60000;
  for (let n = 0; n < 120 && performance.now() < deadline; n++) {
    if (recoveredAgent(f, installation).ready) return Math.ceil(performance.now() - started);
    await pause();
  }
  throw Error('Restarted agent did not become ready within budget');
}

export function stoppedOriginalCount(f: Fixture, installation: string): number {
  const ids = f.docker
    .run(['ps', '-aq', '--no-trunc', '--filter', `label=dev.beetle.installation=${installation}`])
    .split('\n')
    .filter(Boolean);
  assert(ids.length <= 16 && ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  if (!ids.length) return 0;
  const rows = f.docker.json<unknown[]>(['inspect', ...ids]).map(record);
  return rows.filter((row) => row.Image === f.imageIds.engine && record(row.State).Running !== true).length;
}

/**
 * Waits for decision 039's reaper (one sweep a minute per running agent) to remove closed stopped
 * originals. Agent restarts reset its sweep, so cases pause here; owned inventory stays within 8.
 */
export async function awaitReaped(f: Fixture, installation: string, remaining: number) {
  const started = performance.now();
  for (let n = 0; n < 120 && performance.now() - started < 240000; n++) {
    const count = stoppedOriginalCount(f, installation);
    if (count <= remaining) return { reapedMs: Math.ceil(performance.now() - started), remaining: count };
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw Error('Closed stopped originals were not reaped within budget');
}
