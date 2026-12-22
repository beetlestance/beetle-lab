import { requestDocker } from './daemon-client.js';
import { daemonResources } from './capacity.js';
import { containerId, record } from './inspect.js';
import { mailboxVolumeName } from './legacy-volume.js';
import { runtimeName, normalizeIdentity } from './prepare.js';
import type { DockerTransport, Operation } from './types.js';

/**
 * A released runtime named by Journal facts alone (decision 039): the stored runtime ID and
 * spec digest, the attempt identity and the installation ID. No catalog or RuntimePlan.
 */
export interface RetainedRuntime {
  readonly name: string;
  readonly runtimeId: string;
  readonly labels: Readonly<Record<string, string>>;
}
export interface RetainedFacts {
  readonly installationId: string;
  readonly organizationId: string;
  readonly workspaceId: string;
  readonly attemptId: string;
  readonly generation: number;
  readonly intentDigest: string;
  readonly runtimeId: string;
  readonly specDigest: string;
}
export type RetainedReason = 'conflict' | 'running' | 'unavailable' | 'invalid_input';
export class RetainedRuntimeError extends Error {
  constructor(readonly reason: RetainedReason) {
    super(`Retained runtime ${reason}`);
  }
}
const LABEL = 'dev.beetle.';
const MAILBOX = { 'dev.beetle.purpose': 'live-mailbox' };

export function retainedRuntime(facts: RetainedFacts): RetainedRuntime {
  if (!containerId(facts.runtimeId) || !/^[a-f0-9]{64}$/u.test(facts.specDigest))
    throw new RetainedRuntimeError('invalid_input');
  const identity = {
    installationId: facts.installationId,
    organizationId: facts.organizationId,
    workspaceId: facts.workspaceId,
    attemptId: facts.attemptId,
    generation: facts.generation,
  };
  return Object.freeze({
    name: runtimeName(identity),
    runtimeId: facts.runtimeId,
    labels: Object.freeze({
      'dev.beetle.installation': normalizeIdentity(facts.installationId),
      'dev.beetle.organization': normalizeIdentity(facts.organizationId),
      'dev.beetle.workspace': normalizeIdentity(facts.workspaceId),
      'dev.beetle.attempt': normalizeIdentity(facts.attemptId),
      'dev.beetle.generation': String(facts.generation),
      'dev.beetle.intent': facts.intentDigest,
      'dev.beetle.spec': facts.specDigest,
    }),
  });
}
/** Every dev.beetle.* label equals the expected set; image-inherited labels are ignored. */
function ownLabels(value: unknown, expected: Readonly<Record<string, string>>): boolean {
  const labels = record(value);
  if (!labels) return false;
  const own = Object.entries(labels).filter(([key]) => key.startsWith(LABEL));
  return own.length === Object.keys(expected).length && own.every(([key, label]) => expected[key] === label);
}
async function get(transport: DockerTransport, operation: Operation, path: string) {
  const reply = await requestDocker(transport, { ...operation, method: 'GET', path });
  if (!reply.ok || ![200, 404].includes(reply.status)) throw new RetainedRuntimeError('unavailable');
  return reply;
}
async function remove(transport: DockerTransport, operation: Operation, path: string): Promise<void> {
  const reply = await requestDocker(transport, { ...operation, method: 'DELETE', path });
  if (!reply.ok || ![204, 404].includes(reply.status)) throw new RetainedRuntimeError('unavailable');
}
function stoppedOriginal(body: unknown, runtime: RetainedRuntime): void {
  const data = record(body);
  const state = record(data?.State);
  if (!data || !state || data.Id !== runtime.runtimeId || data.Name !== `/${runtime.name}`)
    throw new RetainedRuntimeError('conflict');
  if (!ownLabels(record(data.Config)?.Labels, runtime.labels)) throw new RetainedRuntimeError('conflict');
  const flags = [state.Running, state.Paused, state.Restarting, state.Dead];
  if (!['exited', 'created'].includes(state.Status as string) || flags.some((flag) => flag !== false))
    throw new RetainedRuntimeError('running');
}
/** The exact original is stopped, or both its ID and its name are absent. A replacement refuses. */
export async function inspectRetained(
  transport: DockerTransport,
  operation: Operation,
  runtime: RetainedRuntime,
): Promise<'stopped' | 'missing'> {
  const byId = await get(transport, operation, `/v1.47/containers/${runtime.runtimeId}/json`);
  if (byId.status === 200) {
    stoppedOriginal(byId.body, runtime);
    return 'stopped';
  }
  const byName = await get(transport, operation, `/v1.47/containers/${runtime.name}/json`);
  if (byName.status !== 404) throw new RetainedRuntimeError('conflict');
  return 'missing';
}
/** The daemon is the one the installation was verified against. */
export async function qualifyRetainedDaemon(
  transport: DockerTransport,
  operation: Operation,
  daemonId: string,
): Promise<void> {
  const version = await requestDocker(transport, { ...operation, method: 'GET', path: '/version' });
  const info = await requestDocker(transport, { ...operation, method: 'GET', path: '/v1.47/info' });
  if (!daemonResources(version, info, daemonId).ok) throw new RetainedRuntimeError('conflict');
}
/**
 * Deletes the stopped original (force=false, v=true: its anonymous scratch volumes go with it), confirms ID and
 * name absence, then a leftover live-mailbox volume of an earlier release when every dev.beetle.* label matches. Docker refuses an in-use
 * volume because force is never set. Idempotent: an absent container or volume is success.
 */
export async function removeRetained(
  transport: DockerTransport,
  operation: Operation,
  runtime: RetainedRuntime,
): Promise<void> {
  if ((await inspectRetained(transport, operation, runtime)) === 'stopped') {
    await remove(transport, operation, `/v1.47/containers/${runtime.runtimeId}?force=false&v=true`);
    if ((await inspectRetained(transport, operation, runtime)) !== 'missing')
      throw new RetainedRuntimeError('unavailable');
  }
  const name = mailboxVolumeName(runtime.name);
  const volume = await get(transport, operation, `/v1.47/volumes/${name}`);
  if (volume.status === 404) return;
  const data = record(volume.body);
  if (data?.Name !== name || !ownLabels(data.Labels, { ...runtime.labels, ...MAILBOX }))
    throw new RetainedRuntimeError('conflict');
  await remove(transport, operation, `/v1.47/volumes/${name}?force=false`);
  if ((await get(transport, operation, `/v1.47/volumes/${name}`)).status !== 404)
    throw new RetainedRuntimeError('unavailable');
}
