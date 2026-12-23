import { ownerLockKey } from '../adapters/outbound/postgres/owner-lock.js';
import type { PostgresMetadataLocation } from '../adapters/outbound/postgres/worker.js';
import { PrivateFileReader, nativeFiles } from './agent-config/private-file.js';
import type { FileOperations } from './agent-config/private-file.js';
import {
  compareMetadataBinding,
  metadataStoreBinding,
  metadataStoreSettings,
  urlPassword,
  MetadataBindingError,
} from './metadata-binding.js';
import type { MetadataStoreBinding, MetadataStoreSettings } from './metadata-binding.js';

/**
 * Plan P5: the composition root's choice of metadata store. The environment is compared with the
 * selector's binding (`metadata-binding.ts`); a bound Postgres store then gets its connection
 * settings, with the password and CA bundle read as private files (owned by the backend's user,
 * mode 0600 or stricter, one link, bounded), as the agent token is. Secrets stay in memory: they
 * are handed to the helper thread and never reach the binding, a log or an error.
 */
export const POSTGRES_APPLICATION_NAME = 'beetle-lab-backend';
/** Decisions 044 and 085: below the progress watchdog (`STORAGE_STALL_MS`), so a stalled statement fails first. */
export const POSTGRES_STATEMENT_TIMEOUT_MS = 25_000;
/** Past the worker's 30 s bound, and short enough that a lost host does not hold the owner lock for long. */
export const POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS = 40_000;
export const POSTGRES_CONNECT_TIMEOUT_MS = 4000;
const PASSWORD_BYTES = 1024;
const CA_BYTES = 256 * 1024;

export class MetadataStoreError extends Error {
  constructor(
    readonly code: 'configuration' | 'binding_changed',
    options?: ErrorOptions,
  ) {
    super('Metadata store refused', options);
    this.name = 'MetadataStoreError';
  }
}

/** The bound Postgres store, or undefined for SQLite; refuses a mismatch with `binding_changed`. */
export function selectMetadataStore(
  environment: object,
  recorded: MetadataStoreBinding | undefined,
): { readonly binding: MetadataStoreBinding; readonly settings: MetadataStoreSettings } | undefined {
  try {
    const settings = metadataStoreSettings(environment);
    const binding = compareMetadataBinding(settings, recorded);
    return binding && settings ? { binding, settings } : undefined;
  } catch (error) {
    const code = error instanceof MetadataBindingError ? error.code : 'configuration';
    throw new MetadataStoreError(code, { cause: error });
  }
}

async function privateText(reader: PrivateFileReader, path: string, maximum: number): Promise<string> {
  const bytes = await reader.read(path, maximum);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    bytes.fill(0);
  }
}

/** The helper's connection settings for a bound store; reads the private files once. */
export async function postgresLocation(
  environment: object,
  selected: { readonly binding: MetadataStoreBinding; readonly settings: MetadataStoreSettings },
  helperUrl: URL,
  files: FileOperations = nativeFiles,
): Promise<PostgresMetadataLocation> {
  const { binding, settings } = selected;
  const reader = new PrivateFileReader(files);
  try {
    const password =
      settings.passwordFile === null
        ? urlPassword(environment)
        : (await privateText(reader, settings.passwordFile, PASSWORD_BYTES)).replace(/\r?\n$/, '');
    const ca = settings.caFile === null ? undefined : await privateText(reader, settings.caFile, CA_BYTES);
    if (password === '') throw new MetadataStoreError('configuration');
    return Object.freeze({
      helperUrl: helperUrl.href,
      installationId: binding.installationId,
      settings: Object.freeze({
        host: binding.host.replace(/^\[(.*)\]$/, '$1'),
        port: binding.port,
        database: binding.database,
        ...(binding.schema === undefined ? {} : { schema: binding.schema }),
        user: settings.user,
        ...(password === undefined ? {} : { password }),
        sslMode: settings.sslMode,
        ...(ca === undefined ? {} : { ca }),
        applicationName: POSTGRES_APPLICATION_NAME,
        statementTimeoutMs: POSTGRES_STATEMENT_TIMEOUT_MS,
        idleInTransactionTimeoutMs: POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS,
        connectTimeoutMs: POSTGRES_CONNECT_TIMEOUT_MS,
        lockKey: ownerLockKey(binding.installationId),
      }),
    });
  } catch (error) {
    if (error instanceof MetadataStoreError) throw error;
    throw new MetadataStoreError('configuration', { cause: error });
  }
}

/**
 * Plan P6, for setup: the connection settings of the database `settings` name, for
 * `installationId` (a fresh setup or a move binds it; a bound one compares first).
 */
export function metadataLocation(
  environment: object,
  settings: MetadataStoreSettings,
  installationId: string,
  helperUrl: URL,
  files: FileOperations = nativeFiles,
): Promise<PostgresMetadataLocation> {
  return postgresLocation(
    environment,
    { binding: metadataStoreBinding(settings, installationId), settings },
    helperUrl,
    files,
  );
}

export {
  compareMetadataBinding,
  DATABASE_ENVIRONMENT,
  MetadataBindingError,
  metadataBindingHints,
  metadataStoreBinding,
  metadataStoreSettings,
  upgradeSchemaName,
  UPGRADE_SCHEMA_PATTERN,
} from './metadata-binding.js';
export type { MetadataStoreBinding, MetadataStoreSettings, MetadataBindingReason } from './metadata-binding.js';
