import type { EngineManifest } from '@beetle/contracts';
import type { InstallationValues } from '@beetle/contracts/api';
import type { PoolConfiguration } from '../../agent/src/admission/index.js';
import type { EngineProviderSettings } from '../../agent/src/engine-provider/index.js';
import type { DockerTransport } from '../../agent/src/backends/docker/index.js';
import type { ArtefactStoreSettings } from '../../app/src/bootstrap/store-binding.js';
import type { MetadataStoreSettings } from '../../app/src/bootstrap/metadata-store.js';
import type { PostgresMetadataLocation } from '../../app/src/adapters/outbound/postgres/setup/index.js';

export interface ProvisionEngine {
  readonly manifest: EngineManifest;
  readonly manifestId: string;
  readonly profileId: string;
  readonly catalogVersion: number;
  readonly configVersion: 1;
  readonly tmpfsBytes: number;
}
export interface ProvisionRequest {
  readonly root: string;
  readonly uid: number;
  readonly gid: number;
  readonly externalOrigin: string;
  readonly agentOrigin: string;
  readonly dockerSocket: string;
  readonly agentContainer: string;
  readonly agentImage: string;
  readonly agentIdentity?: 'socket-group-drop-v1';
  /** Decision 061: optional; absent means `docker` with the admission ceilings. */
  readonly engineProvider?: EngineProviderSettings;
  readonly engineImage: string;
  readonly targetNetwork: string;
  readonly installationValues: InstallationValues;
  readonly agentPolicy: Omit<PoolConfiguration, 'profiles'>;
  readonly engine: ProvisionEngine;
  readonly exportEngine?: ProvisionEngine & { readonly image: string; readonly sourceProfileId: string };
}
/** Image references by role; `export` only when the request has an export engine. */
export interface ImageNames {
  readonly agent: string;
  readonly engine: string;
  readonly export?: string;
}
export interface ProvisionContext {
  readonly docker: DockerTransport;
  /**
   * Decision 040: the image references this run inspects, when they differ from the ones the
   * request (and so the request digest) was recorded with. Never part of the digest.
   */
  readonly images?: ImageNames;
  /**
   * Decision 044: the artefact store this run's environment names (BEETLE_S3_*), redacted;
   * absent or null for none. Compared with the selector's binding, never part of the digest.
   */
  readonly stores?: ArtefactStoreSettings | null;
  /**
   * Plan P6: the PostgreSQL metadata store this run's environment names (BEETLE_DATABASE_*),
   * redacted, and how to reach it; absent or null for SQLite. Never part of the digest.
   */
  readonly metadata?: MetadataSetup | null;
  readonly agentWorkerUrl: URL;
  readonly backendWorkerUrl: URL;
  readonly signal: AbortSignal;
  readonly deadline: number;
}
/** The metadata database setup may use; the secrets stay inside `location`. */
export interface MetadataSetup {
  readonly settings: MetadataStoreSettings;
  /** Connection settings for `installationId`'s database, reading the password and CA files now. */
  location(installationId: string): Promise<PostgresMetadataLocation>;
}
/** Decision 044's condition, as setup measured it: the median round trip and the supported limit. */
export interface MetadataStoreReport {
  readonly kind: 'postgres';
  readonly roundTrip: {
    readonly medianMs: number;
    readonly maxMs: number;
    readonly samples: number;
    readonly limitMs: number;
  };
  /** True when the median exceeds the limit: setup warns, it does not refuse. */
  readonly slow: boolean;
  /** True unless TLS verifies the server's name (`verify-full`): setup warns. */
  readonly tlsOptOut: boolean;
}
export interface ProvisionResult {
  readonly installationId: string;
  readonly status: 'created' | 'unchanged';
  /** Plan P6: a fresh setup with PostgreSQL metadata. */
  readonly metadataStore?: MetadataStoreReport;
  readonly paths: Readonly<{
    installation: string;
    backendAgent: string;
    agent: string;
    receipt: string;
    backendData: string;
    agentJournal: string;
    agentStaging: string;
  }>;
}
export type ProvisionErrorCode =
  | 'invalid_input'
  | 'inspection'
  | 'image_unavailable'
  | 'unsafe_root'
  | 'conflict'
  | 'recovery_required'
  | 'upgrade_required'
  | 'upgrade_blocked'
  | 'origin_blocked'
  | 'move_blocked'
  | 'move_required'
  | 'store_move_required'
  | 'external_store'
  | 'binding_changed'
  | 'network_access_required'
  | 'cancelled'
  | 'deadline'
  | 'io'
  | 'cleanup';
export class ProvisionError extends Error {
  constructor(
    readonly code: ProvisionErrorCode,
    options?: ErrorOptions,
  ) {
    super('Installation provisioning failed', options);
    this.name = 'ProvisionError';
  }
}
/** Decision 090: `BEETLE_MAX_RUN_TIME` could not be applied; `hint` says what to do. */
export class RunTimeRefusedError extends ProvisionError {
  constructor(
    code: 'invalid_input' | 'upgrade_blocked',
    readonly hint: string,
  ) {
    super(code);
    this.name = 'RunTimeRefusedError';
  }
}
/** A refused capacity change that would have had no effect; `hint` is printed after the code. */
export class BelowPoolError extends ProvisionError {
  readonly hint =
    'The shared CPU and memory pool in Settings is lower than this memory, so it would change nothing. ' +
    'Raise the pool first, under Settings, Installation, Shared capacity.';
  constructor() {
    super('invalid_input');
  }
}
/** An image Docker does not hold and could not download, with Docker's own reason. */
export class ImagePullError extends ProvisionError {
  constructor(
    readonly reference: string,
    readonly reason: string,
    options?: ErrorOptions,
  ) {
    super('image_unavailable', options);
    this.name = 'ImagePullError';
    this.message = `Image ${reference} is not on this Docker host and could not be downloaded: ${reason}. Check the name and the network, or bring the image in with \`docker pull\`, \`docker load\` or a build, then run setup again.`;
  }
}
/** Upgrade refusal naming each fixed blocking category; names never carry user data. */
export class UpgradeBlockedError extends ProvisionError {
  /** `installed`: the recorded release, when `release_not_supported` refuses it. */
  constructor(
    readonly items: readonly string[],
    readonly installed?: string,
  ) {
    super('upgrade_blocked');
    this.name = 'UpgradeBlockedError';
  }
}
/** Decision 071: the volume cannot hold the safe copy with its margin; nothing was written. */
export class InsufficientSpaceError extends UpgradeBlockedError {
  constructor(
    readonly requiredBytes: number,
    readonly freeBytes: number,
  ) {
    super(['insufficient_space']);
    this.name = 'InsufficientSpaceError';
  }
}
/** Setup whose deployment bindings differ from those the installation recorded; fixed names only. */
export class BindingChangedError extends ProvisionError {
  constructor(
    readonly items: readonly string[],
    options?: ErrorOptions,
  ) {
    super('binding_changed', options);
    this.name = 'BindingChangedError';
  }
}
/** Origin-change refusal naming each fixed blocking category; names never carry user data. */
export class OriginBlockedError extends ProvisionError {
  constructor(readonly items: readonly string[]) {
    super('origin_blocked');
    this.name = 'OriginBlockedError';
  }
}
/** Data-move refusal naming each fixed blocking category (decision 037); names never carry user data. */
export class MoveBlockedError extends ProvisionError {
  constructor(readonly items: readonly string[]) {
    super('move_blocked');
    this.name = 'MoveBlockedError';
  }
}
