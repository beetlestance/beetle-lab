import { request as httpRequest } from 'node:http';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { DockerTransport } from '../../../agent/src/backends/docker/index.js';
import { ProvisionError } from '../types.js';
import { paths } from '../src/configuration.js';
import type { CandidateStack, ProbeReply, ProbeRound, RunningCandidate } from './health.js';

/** What the Compose setup container knows about the stack it checks. */
export interface ComposeCandidate {
  readonly docker: DockerTransport;
  readonly signal: AbortSignal;
  readonly deadline: number;
  /** The Compose home: the data volume's mount point in every service. */
  readonly home: string;
  readonly root: string;
  readonly externalOrigin: string;
  readonly access: 'local' | 'network';
  /** The backend image reference Compose runs (BEETLE_BACKEND_IMAGE). */
  readonly backendImage: string;
  /** The pinned candidate agent image ID and the container name the agent verifies. */
  readonly agentImage: string;
  readonly agentContainer: string;
  readonly agentPort: number;
  readonly token: string;
  readonly operationId: string;
  /** This setup container, whose network namespace the check shares; defaults to the hostname. */
  readonly self?: string;
  /**
   * Decision 044: `NAME=value` entries of the store environment (BEETLE_S3_* and the AWS chain)
   * for the candidate backend; empty or absent for a local installation. The candidate shares
   * this container's networks, `stores` included when `compose.stores.yml` gives it one.
   */
  readonly storeEnvironment?: readonly string[];
}
const BACKEND_PORT = 4311;
const LABEL = 'dev.beetle.upgrade-check';
const runtime = {
  ReadonlyRootfs: true,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges:true'],
  Tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=16777216' },
  Memory: 256 * 1024 * 1024,
  NanoCpus: 1_000_000_000,
  PidsLimit: 64,
  LogConfig: { Type: 'local', Config: { 'max-size': '1m', 'max-file': '2' } },
};
interface Shared {
  readonly volume: string;
  readonly socket: string;
  readonly self: string;
}
const volume = (shared: Shared, root: string, subpath: string, readOnly = false) => ({
  Type: 'volume',
  Source: shared.volume,
  Target: join(root, subpath),
  ReadOnly: readOnly,
  VolumeOptions: { NoCopy: true, Subpath: join('data', subpath) },
});
/** The Compose `agent` service, as the agent verifies itself (decision 037 subpaths). */
export function agentSpec(input: ComposeCandidate, shared: Shared): Record<string, unknown> {
  return {
    Image: input.agentImage,
    User: '0:0',
    Entrypoint: ['node', '/beetle/agent/container.js'],
    Env: [`BEETLE_AGENT_CONFIG_FILE=${paths(input.root).agent}`],
    Labels: { [LABEL]: input.operationId },
    HostConfig: {
      ...runtime,
      Init: false,
      CapAdd: ['CAP_SETGID', 'CAP_SETUID'],
      NetworkMode: `container:${shared.self}`,
      Mounts: [
        volume(shared, input.root, 'config', true),
        { Type: 'bind', Source: shared.socket, Target: '/var/run/docker.sock', ReadOnly: true },
        volume(shared, input.root, 'agent/journal'),
        volume(shared, input.root, 'agent/staging'),
        volume(shared, input.root, 'backend/inputs/published', true),
      ],
    },
  };
}
/** The Compose `backend` service, listening on loopback only inside the shared namespace. */
export function backendSpec(input: ComposeCandidate, shared: Shared): Record<string, unknown> {
  const p = paths(input.root);
  return {
    Image: input.backendImage,
    User: '1000:1000',
    Env: [
      `BEETLE_CONFIG_FILE=${p.installation}`,
      `BEETLE_AGENT_CONFIG_FILE=${p.backendAgent}`,
      `BEETLE_DATA_DIR=${p.backendData}`,
      'BEETLE_LOCAL_ACCESS=automatic',
      `BEETLE_EXTERNAL_ORIGIN=${input.externalOrigin}`,
      `BEETLE_ACCESS=${input.access}`,
      'BEETLE_LISTEN_HOST=127.0.0.1',
      ...(input.storeEnvironment ?? []),
    ],
    Labels: { [LABEL]: input.operationId },
    HostConfig: {
      ...runtime,
      Init: true,
      NetworkMode: `container:${shared.self}`,
      Mounts: [volume(shared, input.root, 'config', true), volume(shared, input.root, 'backend')],
    },
  };
}
class Daemon {
  constructor(private readonly input: ComposeCandidate) {}
  async call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const { docker, signal, deadline } = this.input;
    const reply = await docker.request({
      method,
      path: `/v1.47/containers/${path}`,
      ...(body === undefined ? {} : { body }),
      signal,
      deadline: Math.min(deadline, performance.now() + 25_000),
    });
    if (!reply.ok) throw new ProvisionError('inspection');
    return { status: reply.status, body: reply.body };
  }
  async inspect(name: string): Promise<{ running: boolean; label: string | null } | null> {
    const reply = await this.call('GET', `${encodeURIComponent(name)}/json`);
    if (reply.status === 404) return null;
    if (reply.status !== 200) throw new ProvisionError('inspection');
    const body = reply.body as { State?: { Running?: unknown }; Config?: { Labels?: Record<string, unknown> | null } };
    const label = body.Config?.Labels?.[LABEL];
    return { running: body.State?.Running === true, label: typeof label === 'string' ? label : null };
  }
  /** Stops (bounded grace) and removes a container; an absent one is already gone. */
  async remove(name: string): Promise<void> {
    const id = encodeURIComponent(name);
    const stopped = await this.call('POST', `${id}/stop?t=20`);
    if (![204, 304, 404].includes(stopped.status)) throw new ProvisionError('recovery_required');
    const removed = await this.call('DELETE', `${id}?force=false`);
    if (![204, 404].includes(removed.status)) throw new ProvisionError('recovery_required');
  }
  async run(name: string, spec: Record<string, unknown>): Promise<void> {
    const created = await this.call('POST', `create?name=${encodeURIComponent(name)}`, spec);
    if (created.status !== 201) throw new ProvisionError('upgrade_blocked');
    const started = await this.call('POST', `${encodeURIComponent(name)}/start`);
    if (started.status !== 204 && started.status !== 304) throw new ProvisionError('upgrade_blocked');
  }
}
/** The data volume and Docker socket this setup container was given, read from its own inspection. */
async function sharedMounts(daemon: Daemon, input: ComposeCandidate): Promise<Shared> {
  const self = input.self ?? hostname();
  const reply = await daemon.call('GET', `${encodeURIComponent(self)}/json`);
  if (reply.status !== 200) throw new ProvisionError('inspection');
  const body = reply.body as { Id?: unknown; Mounts?: unknown };
  const mounts = Array.isArray(body.Mounts) ? (body.Mounts as Record<string, unknown>[]) : [];
  const data = mounts.find((mount) => mount.Destination === input.home && mount.Type === 'volume');
  const socket = mounts.find((mount) => mount.Destination === '/var/run/docker.sock' && mount.Type === 'bind');
  if (typeof body.Id !== 'string' || typeof data?.Name !== 'string' || typeof socket?.Source !== 'string')
    throw new ProvisionError('inspection');
  return { volume: data.Name, socket: socket.Source, self: body.Id };
}
function json(chunks: readonly Buffer[]): unknown {
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
}
/** One bounded loopback GET; a refused, slow or malformed reply reads as no answer. */
export function probe(port: number, path: string, token?: string): Promise<ProbeReply | null> {
  return new Promise((resolve) => {
    const headers = token ? { authorization: `Bearer ${token}` } : undefined;
    const request = httpRequest(
      { host: '127.0.0.1', port, path, method: 'GET', agent: false, timeout: 2000, ...(headers ? { headers } : {}) },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 1_048_576) request.destroy();
          else chunks.push(chunk);
        });
        response.once('end', () => resolve({ status: response.statusCode ?? 0, body: json(chunks) }));
        response.once('error', () => resolve(null));
      },
    );
    request.once('timeout', () => request.destroy());
    request.once('error', () => resolve(null));
    request.end();
  });
}
/**
 * The candidate stack for the health check: the Compose agent and backend services, created
 * by this setup container from the candidate images in its own network namespace (so `agent`
 * resolves through its `extra_hosts` and both listen on its loopback), labelled with the
 * operation. Leftovers of an interrupted check, and a stopped Compose agent holding the
 * agent's name, are removed first.
 */
export function composeCandidate(input: ComposeCandidate): CandidateStack {
  const daemon = new Daemon(input);
  const backend = `${input.agentContainer.replace(/-agent$/u, '')}-upgrade-check`;
  const names = [backend, input.agentContainer];
  const stopAll = async () => {
    for (const name of names) await daemon.remove(name);
  };
  return {
    async start(): Promise<RunningCandidate> {
      const shared = await sharedMounts(daemon, input);
      for (const name of names) {
        const found = await daemon.inspect(name);
        if (found?.running && found.label === null) throw new ProvisionError('upgrade_blocked');
        if (found) await daemon.remove(name);
      }
      try {
        await daemon.run(input.agentContainer, agentSpec(input, shared));
        await daemon.run(backend, backendSpec(input, shared));
      } catch (error) {
        await stopAll();
        throw error;
      }
      return {
        probe: async (): Promise<ProbeRound> => {
          const [b, a] = await Promise.all([daemon.inspect(backend), daemon.inspect(input.agentContainer)]);
          const [readiness, agentHealth, capabilities] = await Promise.all([
            probe(BACKEND_PORT, '/health/ready'),
            probe(input.agentPort, '/healthz'),
            probe(input.agentPort, '/runner/v1/capabilities', input.token),
          ]);
          return { backendRunning: !!b?.running, agentRunning: !!a?.running, readiness, agentHealth, capabilities };
        },
        stop: stopAll,
      };
    },
  };
}
