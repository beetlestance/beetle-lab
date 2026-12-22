import type { InstallationProfile } from './types.js';

export function validTemporaryProfile(profile: InstallationProfile): boolean {
  return Number.isSafeInteger(profile.tmpfsBytes) && profile.tmpfsBytes >= 4096 && profile.tmpfsBytes <= 67108864;
}
/** The one bounded scratch tmpfs; live frames no longer take a carve-out, they go over HTTP. */
export function temporaryMounts(profile: InstallationProfile): Readonly<Record<string, string>> {
  return { '/tmp': `rw,noexec,nosuid,nodev,size=${profile.tmpfsBytes},mode=1777` };
}
