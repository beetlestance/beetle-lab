/** The backend's answer to setup, checked against this host (decision 078). */
import type { HostFacts } from './host.js';
import { SetupRefusal } from './host.js';

interface EngineEntry {
  readonly profile: {
    readonly installationId: string;
    readonly imageDigest: string;
    readonly stagingRoot: string;
    readonly user: string;
    readonly network: { readonly profile: string; readonly name: string };
  };
}
export interface Catalogue {
  readonly agentId: string;
  readonly installationId: string;
  readonly minimumFreeBytes: number;
  readonly engines: readonly EngineEntry[];
}
export function captureCatalogue(message: Record<string, unknown>): Catalogue {
  const { agentId, installationId, minimumFreeBytes, engines } = message as unknown as Catalogue;
  if (
    typeof agentId !== 'string' ||
    typeof installationId !== 'string' ||
    !Number.isSafeInteger(minimumFreeBytes) ||
    !Array.isArray(engines) ||
    !engines.every((engine) => engine?.profile?.installationId === installationId)
  )
    throw new SetupRefusal('The backend sent an unusable engine catalogue.');
  return { agentId, installationId, minimumFreeBytes, engines };
}
/**
 * Every agent runs the same pinned engines from the same container paths and target network name, so
 * a host that differs is told what to set instead of being enrolled and never given a run.
 */
export function matchCatalogue(catalogue: Catalogue, host: HostFacts, home: string, instance: string): void {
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
    if (!host.engineImageIds.has(profile.imageDigest))
      throw new SetupRefusal(
        `This host does not have engine image ${profile.imageDigest}. Use the backend's own images: its release's, or copied with docker save and docker load.`,
      );
  }
}
