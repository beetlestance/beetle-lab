import type { EngineManifest, InstalledIdentity, Offer, StandaloneExportAssignment } from '@beetle/contracts';
import type { ConfigSchema } from '@beetle/contracts/engine-config';
import type { ApprovedProfile, ValidationIdentity } from '../admission/index.js';
import type { InstallationProfile, StagingVolume } from '../backends/docker/index.js';

export interface EngineRegistration {
  readonly manifest: EngineManifest;
  readonly profile: InstallationProfile;
  readonly configVersion: number;
  readonly validation: Readonly<Omit<ValidationIdentity, 'configDigest'>>;
  readonly configSchema: ConfigSchema;
}
export interface InstalledEngine extends EngineRegistration {
  readonly installedIdentity: Readonly<InstalledIdentity>;
  readonly approved: Readonly<ApprovedProfile>;
}
export interface PreflightOffer {
  readonly offer: Readonly<Offer>;
  readonly engine: Readonly<InstalledEngine>;
  readonly validation: Readonly<ValidationIdentity>;
}
export interface ReportSource {
  readonly url: string;
  launch(name: string): string;
}
export interface Catalog {
  readonly engines: readonly Readonly<InstalledEngine>[];
  /** The verified staging volume (decision 037); set at startup, never from configuration. */
  readonly stagingVolume?: StagingVolume;
  /** Where reporting engines find the agent and how their launch credential is made (decision 074); set at startup. */
  readonly report?: ReportSource;
  preflight(input: unknown): PreflightOffer;
  preflightExport(input: unknown): PreflightOffer & { readonly assignment: StandaloneExportAssignment };
  /** Recovery resolves exact persisted identity; never silently upgrades. */
  resolve(
    offer: Offer,
    validation: ValidationIdentity,
    assignment?: StandaloneExportAssignment | null,
  ): Readonly<InstalledEngine>;
}
export type CatalogReason =
  'invalid_registration' | 'invalid_offer' | 'unapproved_engine' | 'invalid_config' | 'identity';
export class CatalogError extends Error {
  constructor(readonly reason: CatalogReason) {
    super(`Engine catalog ${reason}`);
  }
}
