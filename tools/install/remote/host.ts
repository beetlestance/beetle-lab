/** What a remote agent host must hold before it can enrol (decision 078), read from its own Docker. */
import { encodeJson } from '@beetle/contracts';
import { contentDigests } from '../../../agent/src/backends/docker/index.js';
import type { DockerTransport } from '../../../agent/src/backends/docker/index.js';
import { SHARE_STEP } from '../capacity/share.js';
import { starterPolicy } from '../starter/policy.js';

const MiB = 1_048_576;
/** An agent-only host runs no backend, chart worker or frontend, so less is kept from runs. */
const controlReserve = { cpuMillis: 1100, memoryBytes: 320 * MiB, pids: 80, outputBytes: 0, stagingBytes: 0 };

export class SetupRefusal extends Error {}
export interface HostFacts {
  readonly daemonId: string;
  readonly cpuMillis: number;
  readonly memoryBytes: number;
  readonly agentImageId: string;
  readonly defaultRuntime: string;
  /** The local ID of each engine image, with the digests that name its content on any host. */
  readonly engineImages: readonly { readonly id: string; readonly digests: readonly string[] }[];
}
async function get(docker: DockerTransport, path: string, missing: string): Promise<Record<string, unknown>> {
  const reply = await docker.request({
    method: 'GET',
    path,
    deadline: performance.now() + 10_000,
    signal: new AbortController().signal,
  });
  if (!reply.ok || reply.status !== 200) throw new SetupRefusal(missing);
  return JSON.parse(encodeJson(reply.body, 1_048_576)) as Record<string, unknown>;
}
export async function inspectHost(
  docker: DockerTransport,
  images: { agent: string; engines: readonly string[] },
  network: string,
): Promise<HostFacts> {
  const info = await get(docker, '/v1.47/info', 'Docker did not answer.');
  const image = async (name: string) => {
    const found = await get(docker, `/v1.47/images/${encodeURIComponent(name)}/json`, `Image ${name} is not here.`);
    return { id: String(found.Id), digests: contentDigests(found) };
  };
  await get(docker, `/v1.47/networks/${encodeURIComponent(network)}`, `Docker network ${network} is not here.`);
  return {
    daemonId: String(info.ID),
    cpuMillis: Number(info.NCPU) * 1000,
    memoryBytes: Number(info.MemTotal),
    defaultRuntime: String(info.DefaultRuntime),
    agentImageId: (await image(images.agent)).id,
    engineImages: await Promise.all(images.engines.map(image)),
  };
}
/** The starter's agent policy, with this host's share of CPU and memory. */
export function hostPolicy(host: Pick<HostFacts, 'cpuMillis' | 'memoryBytes'>) {
  const base = starterPolicy().agentPolicy;
  const share = (key: 'cpuMillis' | 'memoryBytes') => {
    const free = host[key] - controlReserve[key] - base.headroom[key];
    const value = Math.floor(free / SHARE_STEP[key]) * SHARE_STEP[key];
    if (!Number.isSafeInteger(value) || value < SHARE_STEP[key])
      throw new SetupRefusal('This host is too small to run a load engine beside the agent.');
    return value;
  };
  const budget = { cpuMillis: share('cpuMillis'), memoryBytes: share('memoryBytes') };
  return {
    ...base,
    pool: { ...base.pool, ...budget },
    perRun: { ...base.perRun, ...budget },
    controlReserve: { ...controlReserve },
  };
}
