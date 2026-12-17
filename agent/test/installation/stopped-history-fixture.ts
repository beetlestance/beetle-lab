import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { encodeK6HistoryCheckpoint, K6_HISTORY_CHECKPOINT_NAMES } from '@beetle/contracts/k6-live';
import type { K6LiveApproval } from '@beetle/contracts/k6-live';
import type { LiveMetricArchivePrefix } from '@beetle/contracts/api';
import { configuration, observation } from '../admission/fixtures.js';
import { frame } from '../live-metrics/fixtures.js';
import type { fixture } from './fixtures.js';
import { operation, scope } from './fixtures.js';
import { allocation, recover } from '../../src/installation/recovery.js';
import type { Journal } from '../../src/journal/index.js';
import { JournalError } from '../../src/journal/index.js';
import { nodePorts } from '../../src/collection/output/index.js';
import type { OutputPorts } from '../../src/collection/output/index.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const uid = (suffix: number) => `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`;

export async function writeCheckpoint(path: string, approval: K6LiveApproval): Promise<void> {
  const scope = approval.scope;
  const dataId = uid(12);
  const header = (format: string) => JSON.stringify({ format, version: 1, scope, dataArtifactId: dataId }) + '\n';
  const dataHeader = header('beetle-k6-metric-windows');
  const window = { startTimeMs: 0, endTimeMs: 1000, series: [] };
  const row = JSON.stringify({ kind: 'window', sequence: 1, window }) + '\n';
  const data = dataHeader + row;
  const index =
    header('beetle-k6-metric-index') +
    JSON.stringify({
      sequence: 1,
      startTimeMs: 0,
      endTimeMs: 1000,
      offset: Buffer.byteLength(dataHeader),
      length: Buffer.byteLength(row),
    }) +
    '\n';
  const prefix: LiveMetricArchivePrefix = {
    scope,
    windows: 1,
    endTimeMs: 1000,
    data: {
      artifactId: dataId,
      relativePath: 'metric-windows.ndjson',
      bytes: Buffer.byteLength(data),
      sha256: hash(data),
    },
    index: {
      artifactId: uid(13),
      relativePath: 'metric-index.ndjson',
      bytes: Buffer.byteLength(index),
      sha256: hash(index),
    },
  };
  await writeFile(join(path, prefix.data.relativePath), data, { mode: 0o600 });
  await writeFile(join(path, prefix.index.relativePath), index, { mode: 0o600 });
  await writeFile(join(path, K6_HISTORY_CHECKPOINT_NAMES[0]), encodeK6HistoryCheckpoint(prefix, approval, hash), {
    mode: 0o600,
  });
}

type Environments = ReturnType<typeof fixture>;
interface ExitedOptions {
  /** Drive a manager that writes a checkpoint while running and publishes history with the absence. */
  readonly publish?: boolean;
  /** Fail every absence close before it reaches the journal worker, as a crash before the receipt would. */
  readonly withholdAbsence?: boolean;
  /** File ports for the installation's stopped checkpoint read (`stoppedHistoryPorts`). */
  readonly ports?: OutputPorts;
}

/** Runs `effect` once on the opened path, right after the stopped read opens a file named `name`. */
export function afterOpen(name: string, effect: (path: string) => Promise<void>): OutputPorts & { fired(): boolean } {
  let fired = false;
  const open = (async (...args: Parameters<OutputPorts['open']>) => {
    const handle = await nodePorts.open(...args);
    const path = String(args[0]);
    if (!fired && basename(path) === name) {
      fired = true;
      await effect(path);
    }
    return handle;
  }) as OutputPorts['open'];
  return { ...nodePorts, open, fired: () => fired };
}

/** Fails absence closes without committing; every other journal call reaches the real worker. */
function withholdingAbsence(journal: Journal): Journal {
  return new Proxy(journal, {
    get(target, property) {
      if (property === 'closeOutputAbsence') return () => Promise.reject(new JournalError('unavailable'));
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

export function outputPath(plan: ReturnType<typeof recover>): string {
  return plan.spec.HostConfig.Mounts.find((mount) => mount.Target === '/beetle/output')!.Source;
}

/** An exited, released k6 attempt plus the inputs `recoverStoppedObservation` needs for it. */
export async function exitedAttempt(environments: Environments, options: ExitedOptions = {}) {
  const { publish = false, withholdAbsence = false, ports } = options;
  const env = await environments.setup(65_536, true);
  const config = configuration();
  config.maxTimeoutMs = 10_000;
  config.pool.outputBytes = 65_536;
  config.perRun.outputBytes = 65_536;
  await env.owner.admission({ kind: 'configure', configuration: config });
  const measured = observation(env.time.wall());
  measured.capacity.outputBytes = 65_536;
  await env.owner.admission({ kind: 'observe', observation: measured });
  const key = scope(env.offer);
  const approval: K6LiveApproval = {
    scope: key,
    producerEpoch: uid(10),
    subset: frame().subset,
    targetIntervalMs: null,
  };
  const manager = env.create({
    ...(publish ? { stoppedHistoryApproval: () => approval } : {}),
    ...(withholdAbsence ? { journal: withholdingAbsence(env.owner) } : {}),
    ...(ports ? { stoppedHistoryPorts: ports } : {}),
  });
  await env.accepted(manager);
  if (publish) await driveWithCheckpoint(env, manager, key, approval);
  else if (withholdAbsence) await driveUntilWithheld(env, manager, key);
  else await env.finish(manager);
  const reservation = (await allocation(env.owner, key))!;
  const snapshot = await env.owner.get(key);
  const plan = recover(env.catalog, env.offer, reservation);
  const launch = { key, plan };
  const recovery = {
    snapshot,
    reservation,
    launch,
    offer: env.offer,
    namespaceIdentity: env.options.gate.namespaceIdentity,
    approval: () => approval,
    tasks: env.owner.stagingNamespace,
    operation: { deadline: performance.now() + 10000 },
  };
  return {
    path: outputPath(plan),
    options: recovery,
    approval,
    manager,
    installation: env.options,
    journal: env.owner,
    journalPath: env.journalPath,
    key,
  };
}

type Env = Awaited<ReturnType<Environments['setup']>>;
type Manager = ReturnType<Env['create']>;
type Key = ReturnType<typeof scope>;

async function driveWithCheckpoint(env: Env, manager: Manager, key: Key, approval: K6LiveApproval): Promise<void> {
  for (let turn = 0; turn < 12; turn++) {
    env.time.advance(1);
    const result = await manager.drive(key, operation());
    if (result.kind === 'released') break;
    if (env.backend.observation.state === 'running') {
      const admitted = (await allocation(env.owner, key))!;
      await writeCheckpoint(outputPath(recover(env.catalog, env.offer, admitted)), approval);
      env.backend.observation = env.backend.known('exited').value;
    }
  }
}

/** Drive until the only remaining step is the withheld absence close. */
async function driveUntilWithheld(env: Env, manager: Manager, key: Key): Promise<void> {
  for (let turn = 0; turn < 12; turn++) {
    env.time.advance(1);
    try {
      const result = await manager.drive(key, operation());
      if (result.kind === 'released') throw new Error('The absence close was not withheld');
    } catch (error) {
      if (error instanceof JournalError && error.code === 'unavailable') return;
      throw error;
    }
    if (env.backend.observation.state === 'running') env.backend.observation = env.backend.known('exited').value;
  }
  throw new Error('The attempt never reached its absence close');
}
