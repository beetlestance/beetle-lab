/** The backend's answer to setup, checked against this host (decision 078). */
import { AGENT_RELEASE } from '../../../agent/src/link/index.js';
import type { HostFacts } from './host.js';
import { SetupRefusal } from './host.js';

interface EngineEntry {
  readonly profile: {
    readonly installationId: string;
    readonly imageDigest: string;
    readonly stagingRoot: string;
    readonly user: string;
    readonly effectiveImage: { readonly defaultRuntime: string };
    readonly network: { readonly profile: string; readonly name: string };
  };
}
export interface Catalogue {
  readonly agentId: string;
  readonly installationId: string;
  readonly minimumFreeBytes: number;
  readonly engines: readonly EngineEntry[];
  readonly release: string;
  /** Per engine image of the backend, the digests that name its content on any host. Empty until its agent has run. */
  readonly releaseDigests: Readonly<Record<string, readonly string[]>>;
}
export function captureCatalogue(message: Record<string, unknown>): Catalogue {
  const { agentId, installationId, minimumFreeBytes, engines, release } = message as unknown as Catalogue;
  if (
    typeof agentId !== 'string' ||
    typeof installationId !== 'string' ||
    !Number.isSafeInteger(minimumFreeBytes) ||
    !Array.isArray(engines) ||
    !engines.every((engine) => engine?.profile?.installationId === installationId)
  )
    throw new SetupRefusal('The backend sent an unusable engine catalogue.');
  return {
    ...{ agentId, installationId, minimumFreeBytes, engines },
    release: String(release),
    releaseDigests: (message.releaseDigests ?? {}) as Catalogue['releaseDigests'],
  };
}
/**
 * Every agent runs the same pinned engines from the same container paths and target network name, so
 * a host that differs is told what to set instead of being enrolled and never given a run. Returns this
 * host's own ID for each engine image that Docker numbers differently here (`PinnedImages`).
 */
export function matchCatalogue(
  catalogue: Catalogue,
  host: HostFacts,
  home: string,
  instance: string,
): Record<string, string> {
  const local: Record<string, string> = {};
  const network = `beetle-${instance}-targets`;
  // Export engines have no network; the engines that reach targets name the instance.
  const reaching = catalogue.engines.find(({ profile }) => profile.network.profile !== 'none')?.profile.network.name;
  const expectedInstance = /^beetle-(.+)-targets$/.exec(reaching ?? '')?.[1];
  for (const { profile } of catalogue.engines) {
    const expectedHome = profile.stagingRoot.replace(/\/data\/agent\/staging$/, '');
    if (expectedHome !== home || (profile.network.profile !== 'none' && profile.network.name !== network))
      throw new SetupRefusal(
        `Set BEETLE_HOME=${expectedHome} and BEETLE_INSTANCE=${expectedInstance} in this host's .env, then run setup again.`,
      );
    const { defaultRuntime } = profile.effectiveImage;
    if (host.defaultRuntime !== defaultRuntime)
      throw new SetupRefusal(
        `Docker's default runtime here is ${host.defaultRuntime} and the backend's host has ${defaultRuntime}. Set the same "default-runtime" in this host's Docker, then run setup again.`,
      );
    const id = localImage(catalogue, host, profile.imageDigest);
    if (id !== profile.imageDigest) local[profile.imageDigest] = id;
  }
  return local;
}
/** The same content by any digest both Dockers checked for themselves: never by name, tag or release number. */
function localImage(catalogue: Catalogue, host: HostFacts, pin: string): string {
  const reported = catalogue.releaseDigests[pin] ?? [];
  const same = new Set([pin, ...reported]);
  const found = host.engineImages.find(({ digests }) => digests.some((digest) => same.has(digest)));
  if (found) return found.id;
  if (catalogue.release !== AGENT_RELEASE)
    throw new SetupRefusal(
      `The backend runs Beetle Lab ${catalogue.release} and this is ${AGENT_RELEASE}. Use compose.agent.yml of ${catalogue.release} here.`,
    );
  if (reported.length === 0)
    throw new SetupRefusal(
      'The backend has not yet seen its own engine images, so they cannot be compared with these. Check that its agent is running and has them, then run setup again.',
    );
  throw new SetupRefusal(
    `This host does not have the backend's engine image ${pin}. Use the images of the same release here. If the backend's were built from source, both hosts need them from one registry, or, with the same processor and Docker image store, copied with docker save and docker load.`,
  );
}
