import type { S3StoreConfig } from '../adapters/outbound/object-store/index.js';
import { captureMetadataBinding } from './metadata-binding.js';
import type { MetadataStoreBinding } from './metadata-binding.js';

/**
 * Decision 044: the environment says where an external store is; the selector records what
 * the installation was bound to. Only non-secret settings are parsed and recorded here.
 * Credentials come from the standard AWS chain (environment or mounted shared files), which
 * this module never reads, so they cannot reach the binding, an error or a log.
 */
export const S3_ENVIRONMENT = Object.freeze({
  bucket: 'BEETLE_S3_BUCKET',
  endpoint: 'BEETLE_S3_ENDPOINT',
  region: 'BEETLE_S3_REGION',
  prefix: 'BEETLE_S3_PREFIX',
  forcePathStyle: 'BEETLE_S3_FORCE_PATH_STYLE',
});
const S3_NAMES: readonly string[] = Object.values(S3_ENVIRONMENT);

/** The redacted settings of an S3-compatible artefact store; absent optional settings are null. */
export interface ArtefactStoreSettings {
  readonly kind: 's3';
  readonly bucket: string;
  /** Scheme, host and port only: no user information, path, query or fragment. */
  readonly endpoint: string | null;
  readonly region: string | null;
  readonly prefix: string | null;
  readonly forcePathStyle: boolean | null;
}
/** The recorded artefact binding: the settings plus the installation the store's marker names. */
export interface ArtefactStoreBinding extends ArtefactStoreSettings {
  readonly installationId: string;
}
/** The selector's `stores` field: absent for a local installation, else one or both stores. */
export interface StoreBinding {
  readonly artefacts?: ArtefactStoreBinding;
  /** PostgreSQL metadata (plan P5; setup writes it from P6). */
  readonly metadata?: MetadataStoreBinding;
}
/** A binding that names the artefact store, as artefact setup and moves build it. */
export interface ArtefactBinding extends StoreBinding {
  readonly artefacts: ArtefactStoreBinding;
}
export type StoreBindingReason = 'invalid' | 'not_moved' | 'changed' | 'marker';
/**
 * `configuration`: unreadable settings.
 * `binding_changed`: the environment no longer matches the recorded binding, including a
 * dropped variable, or it names a store that a local installation was never moved to, or the
 * bound store does not hold this installation's marker object.
 */
export class StoreBindingError extends Error {
  readonly code: 'configuration' | 'binding_changed';
  constructor(readonly reason: StoreBindingReason) {
    super('Store binding refused');
    this.name = 'StoreBindingError';
    this.code = reason === 'invalid' ? 'configuration' : 'binding_changed';
  }
}
/** Fixed operator text per refusal; it never repeats a configured value. */
export const storeBindingHints: Readonly<Record<StoreBindingReason, string>> = Object.freeze({
  invalid:
    'The BEETLE_S3_* settings are incomplete or malformed: BEETLE_S3_BUCKET is required with any of them, and unknown BEETLE_S3_* names are refused.\n',
  not_moved:
    'BEETLE_S3_* names an external artefact store, but this installation keeps its artefacts locally. Setting the environment does not move them: remove the BEETLE_S3_* settings, or move the artefacts first with `setup store move artefacts --to external`.\n',
  changed:
    'The BEETLE_S3_* settings differ from the artefact store this installation recorded, or one was removed. Restore the recorded settings; to bring the artefacts back to local disk, run `setup store move artefacts --to local` with them, then remove them.\n',
  marker:
    "The artefact store answered, but it does not hold this installation's marker object: the bucket or prefix is not the one this installation was set up with, or the marker was removed. Restore the recorded store; changing stores needs `setup store move artefacts`.\n",
});

function invalidUnless(condition: unknown): asserts condition {
  if (!condition) throw new StoreBindingError('invalid');
}
const validBucket = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(value) && !value.includes('..');
const validRegion = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/u.test(value);
/** Relative key prefix: plain segments joined by `/`, with no empty, `.` or `..` segment. */
const validPrefix = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  value.split('/').every((segment) => /^[A-Za-z0-9._-]+$/u.test(segment) && segment !== '.' && segment !== '..');
/** The endpoint's origin, or undefined when it carries anything beyond scheme, host and port. */
function endpointOrigin(value: string): string | undefined {
  if (value.length > 2048) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const plain = !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
  return plain && (url.protocol === 'https:' || url.protocol === 'http:') ? url.origin : undefined;
}
const validEndpoint = (value: unknown): value is string => typeof value === 'string' && endpointOrigin(value) === value;

/** A variable set to the empty string counts as absent, as Compose passes an unset `${NAME:-}`. */
function setting(environment: object, name: string): string | undefined {
  const value: unknown = Object.hasOwn(environment, name) ? (environment as Record<string, unknown>)[name] : undefined;
  return typeof value === 'string' && value !== '' ? value : undefined;
}
/**
 * The artefact store the environment selects, redacted, or null when no BEETLE_S3_* variable
 * is set. Unknown BEETLE_S3_* names and malformed values refuse with `configuration`.
 */
export function artefactStoreSettings(environment: object): ArtefactStoreSettings | null {
  const names = Object.keys(environment).filter(
    (name) => name.startsWith('BEETLE_S3_') && setting(environment, name) !== undefined,
  );
  if (names.length === 0) return null;
  invalidUnless(names.every((name) => S3_NAMES.includes(name)));
  const bucket = setting(environment, S3_ENVIRONMENT.bucket);
  const endpoint = setting(environment, S3_ENVIRONMENT.endpoint);
  const region = setting(environment, S3_ENVIRONMENT.region) ?? null;
  const prefix = setting(environment, S3_ENVIRONMENT.prefix) ?? null;
  const pathStyle = setting(environment, S3_ENVIRONMENT.forcePathStyle);
  invalidUnless(validBucket(bucket));
  const origin = endpoint === undefined ? null : endpointOrigin(endpoint);
  invalidUnless(origin !== undefined);
  invalidUnless(region === null || validRegion(region));
  invalidUnless(prefix === null || validPrefix(prefix));
  invalidUnless(pathStyle === undefined || pathStyle === 'true' || pathStyle === 'false');
  return Object.freeze({
    kind: 's3',
    bucket,
    endpoint: origin,
    region,
    prefix,
    forcePathStyle: pathStyle === undefined ? null : pathStyle === 'true',
  });
}

const BINDING_KEYS = ['kind', 'bucket', 'endpoint', 'region', 'prefix', 'forcePathStyle', 'installationId'];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const nullOr = (value: unknown, check: (value: unknown) => boolean) => value === null || check(value);
/**
 * The selector's recorded `stores`, strictly: unknown entries and fields are refused, and the
 * marker's installation must be the selector's. Throws a plain error, mapped by each reader.
 */
export function captureStoreBinding(value: unknown, installationId: string): StoreBinding {
  const keys = isRecord(value) ? Object.keys(value) : [];
  if (!isRecord(value) || keys.length === 0 || keys.some((key) => key !== 'artefacts' && key !== 'metadata'))
    throw new Error('Invalid store binding');
  const artefacts = value.artefacts;
  if (Object.hasOwn(value, 'artefacts') && !validArtefactBinding(artefacts, installationId))
    throw new Error('Invalid store binding');
  return Object.freeze({
    ...(Object.hasOwn(value, 'artefacts')
      ? { artefacts: Object.freeze({ ...(artefacts as ArtefactStoreBinding) }) }
      : {}),
    ...(Object.hasOwn(value, 'metadata') ? { metadata: recordedMetadata(value.metadata, installationId) } : {}),
  });
}
function recordedMetadata(value: unknown, installationId: string): MetadataStoreBinding {
  try {
    return captureMetadataBinding(value, installationId);
  } catch (cause) {
    throw new Error('Invalid store binding', { cause });
  }
}
function validArtefactBinding(value: unknown, installationId: string): value is ArtefactStoreBinding {
  if (!isRecord(value) || !exactly(value, BINDING_KEYS)) return false;
  return (
    value.kind === 's3' &&
    validBucket(value.bucket) &&
    nullOr(value.endpoint, validEndpoint) &&
    nullOr(value.region, validRegion) &&
    nullOr(value.prefix, validPrefix) &&
    nullOr(value.forcePathStyle, (flag) => typeof flag === 'boolean') &&
    value.installationId === installationId
  );
}
/** The settings part of a binding in a fixed key order, for exact comparison. */
const comparable = (settings: ArtefactStoreSettings) =>
  JSON.stringify([
    settings.kind,
    settings.bucket,
    settings.endpoint,
    settings.region,
    settings.prefix,
    settings.forcePathStyle,
  ]);
/** The binding recorded for these settings, as fresh setup will write it with the store's marker. */
export function artefactStoreBinding(settings: ArtefactStoreSettings, installationId: string): ArtefactBinding {
  return captureStoreBinding({ artefacts: { ...settings, installationId } }, installationId) as ArtefactBinding;
}
export type StoreSelection =
  { readonly kind: 'local' } | { readonly kind: 'external'; readonly artefacts: ArtefactStoreBinding };
/**
 * Every start compares the environment with the recorded binding. Neither set: local. Both
 * set and equal: external. Anything else refuses with `binding_changed`: a dropped or changed
 * variable, or a store named for an installation that was never moved to it. There is no
 * fallback to local files.
 */
export function compareStoreBinding(
  settings: ArtefactStoreSettings | null,
  recorded: StoreBinding | undefined,
): StoreSelection {
  const artefacts = recorded?.artefacts;
  if (!artefacts) {
    if (settings) throw new StoreBindingError('not_moved');
    return Object.freeze({ kind: 'local' });
  }
  if (!settings || comparable(settings) !== comparable(artefacts)) throw new StoreBindingError('changed');
  return Object.freeze({ kind: 'external', artefacts });
}
/** The recorded binding as the adapter's plain config: unset settings are omitted, never defaulted here. */
export function s3StoreConfig(binding: ArtefactStoreBinding): S3StoreConfig {
  return Object.freeze({
    bucket: binding.bucket,
    installationId: binding.installationId,
    ...(binding.endpoint === null ? {} : { endpoint: binding.endpoint }),
    ...(binding.region === null ? {} : { region: binding.region }),
    ...(binding.prefix === null ? {} : { prefix: binding.prefix }),
    ...(binding.forcePathStyle === null ? {} : { forcePathStyle: binding.forcePathStyle }),
  });
}
