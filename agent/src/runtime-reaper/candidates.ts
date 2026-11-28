import type { Scope } from '../admission/index.js';
import { requestDocker } from '../backends/docker/daemon-client.js';
import type { DockerTransport, Operation } from '../backends/docker/index.js';

export interface Candidate {
  readonly key: Scope;
  readonly intentDigest: string;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function filters(value: Record<string, string[]>): string {
  return encodeURIComponent(JSON.stringify(value));
}
async function list(transport: DockerTransport, operation: Operation, path: string): Promise<unknown> {
  const reply = await requestDocker(transport, { ...operation, method: 'GET', path });
  if (!reply.ok || reply.status !== 200) throw Error('Docker listing unavailable');
  return reply.body;
}
/** Docker labels only nominate an attempt; the caller re-derives every fact from the Journal. */
function candidate(labels: unknown): Candidate | undefined {
  const value = record(labels);
  const text = (name: string) => (typeof value?.[`dev.beetle.${name}`] === 'string' ? value[`dev.beetle.${name}`] : '');
  const intentDigest = text('intent') as string;
  if (!value || text('generation') !== '1' || !/^[a-f0-9]{64}$/u.test(intentDigest)) return undefined;
  return {
    key: {
      organizationId: text('organization') as string,
      workspaceId: text('workspace') as string,
      attemptId: text('attempt') as string,
      generation: 1,
    },
    intentDigest,
  };
}
/** Stopped containers, then orphan live mailboxes, of this installation, one entry per attempt. */
export async function reaperCandidates(
  transport: DockerTransport,
  operation: Operation,
  installationId: string,
): Promise<readonly Candidate[]> {
  const label = `dev.beetle.installation=${installationId.toLowerCase()}`;
  const containers = await list(
    transport,
    operation,
    `/v1.47/containers/json?all=true&filters=${filters({ label: [label], status: ['exited', 'created'] })}`,
  );
  const volumes = record(
    await list(
      transport,
      operation,
      `/v1.47/volumes?filters=${filters({ label: [label, 'dev.beetle.purpose=live-mailbox'] })}`,
    ),
  )?.Volumes;
  const found = new Map<string, Candidate>();
  for (const item of [...(Array.isArray(containers) ? containers : []), ...(Array.isArray(volumes) ? volumes : [])]) {
    const next = candidate(record(item)?.Labels);
    if (next && !found.has(next.key.attemptId)) found.set(next.key.attemptId, next);
  }
  return [...found.values()];
}
