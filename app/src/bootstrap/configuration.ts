import { selectInstalledConfiguration } from '@beetle/contracts/installation-generation';
import { captureInstallationReceipt, receiptDigest, recordedStores } from './installation-receipt.js';
import { artefactStoreSettings, compareStoreBinding, StoreBindingError } from './store-binding.js';
import type { ArtefactStoreBinding, StoreBinding } from './store-binding.js';
import { MetadataStoreError, postgresLocation, selectMetadataStore } from './metadata-store.js';
import type { PostgresMetadataLocation } from '../adapters/outbound/postgres/worker.js';
import { loadAgentConfiguration } from './agent-configuration.js';
import { installedRelease, upgradeFenced } from './upgrade-fence.js';
import { readArtefactMove } from './output-runtime/move-fact.js';
import { captureLocalExternalOrigin, loopbackOrigin } from '../adapters/inbound/http/session/index.js';
import { constants } from 'node:fs';
import { access, open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { validateApi } from '@beetle/contracts/api';
import { captureNativeLogDays } from '@beetle/contracts/k6-native-log';
import type { InstallationRecord } from '../domain/settings/index.js';
import type { ApplicationOptions } from './api.js';
import { agentLinkSettings } from './remote-agents/index.js';
import type { AgentLinkEnvironment } from './remote-agents/index.js';
import { readOidcSettings } from './oidc-configuration.js';
import type { OidcEnvironment } from './oidc-configuration.js';

export class BootstrapError extends Error {
  constructor(
    readonly code: 'configuration' | 'data_directory' | 'listener' | 'binding_changed' | 'store_move_required',
    options?: ErrorOptions,
  ) {
    super('Backend startup failed', options);
    this.name = 'BootstrapError';
  }
}
/** Decision 058: BEETLE_OIDC_* (oidc-configuration.ts); network access requires them. */
export interface BackendEnvironment extends OidcEnvironment, AgentLinkEnvironment {
  readonly BEETLE_LOCAL_ACCESS?: string;
  /** `local` (default) or `network` (decision 032). */
  readonly BEETLE_ACCESS?: string;
  readonly BEETLE_CONFIG_FILE?: string;
  readonly BEETLE_INSTALLATION_RECEIPT_FILE?: string;
  readonly BEETLE_AGENT_CONFIG_FILE?: string;
  readonly BEETLE_DATA_DIR?: string;
  /** Decision 082: the address MCP clients use, when it is not the external origin. */
  readonly BEETLE_MCP_ORIGIN?: string | undefined;
  readonly BEETLE_EXTERNAL_ORIGIN?: string;
  readonly BEETLE_LISTEN_HOST?: string;
  readonly BEETLE_LISTEN_PORT?: string;
  /** Decision 088: the secrets key file; absent, Lab keeps one in the data directory. */
  readonly BEETLE_SECRETS_KEY_FILE?: string;
  /** Decision 046: days raw k6 stderr stays readable; absent 90, 0 off, at most 365000. */
  readonly BEETLE_K6_RAW_LOG_DAYS?: string;
  /** Optional release name override; else the bundled package version. Reported, never used for decisions. */
  readonly BEETLE_RELEASE?: string;
  /** Decision 044: an S3-compatible artefact store; checked against the selector's binding. */
  readonly BEETLE_S3_BUCKET?: string;
  readonly BEETLE_S3_ENDPOINT?: string;
  readonly BEETLE_S3_REGION?: string;
  readonly BEETLE_S3_PREFIX?: string;
  readonly BEETLE_S3_FORCE_PATH_STYLE?: string;
  /** Plan P5: PostgreSQL metadata; checked against the selector's `stores.metadata`. */
  readonly BEETLE_DATABASE_URL?: string;
  readonly BEETLE_DATABASE_PASSWORD_FILE?: string;
  readonly BEETLE_DATABASE_CA_FILE?: string;
}
export interface BackendConfiguration {
  readonly application: ApplicationOptions;
  readonly listen: Readonly<{ host: string; port: number }>;
}
function absolute(value: string | undefined): string {
  if (!value || value.length > 4096 || !isAbsolute(value)) throw new BootstrapError('configuration');
  return resolve(value);
}
export function captureInstallationRecord(value: unknown): InstallationRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BootstrapError('configuration');
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).some((key) => !['id', 'version', 'schemaVersion', 'scope', 'values'].includes(key)) ||
    record.version !== 1 ||
    record.schemaVersion !== 2 ||
    !validateApi('Uuid', record.id).ok ||
    !validateApi('InstallationScope', record.scope).ok ||
    !validateApi('InstallationValues', record.values).ok
  ) {
    throw new BootstrapError('configuration');
  }
  return record as unknown as InstallationRecord;
}
async function readInstallation(path: string, receipt: unknown): Promise<InstallationRecord> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let value: unknown;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > 32_768 || info.mode & 0o022)
        throw new BootstrapError('configuration');
      const text = await boundedText(handle);
      value =
        receipt === undefined
          ? (JSON.parse(text) as unknown)
          : selectInstalledConfiguration(receipt, 'installation.json', text, receiptDigest);
    } finally {
      await handle.close();
    }
    return captureInstallationRecord(value);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
async function boundedText(handle: FileHandle): Promise<string> {
  const buffer = new Uint8Array(32_769);
  let size = 0;
  for (let calls = 0; calls < 64; calls++) {
    const read = await handle.read(buffer, size, buffer.byteLength - size, size);
    size += read.bytesRead;
    if (size > 32_768) throw new BootstrapError('configuration');
    if (read.bytesRead === 0) return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
  }
  throw new BootstrapError('configuration');
}
async function dataDirectory(path: string): Promise<string> {
  try {
    const canonical = await realpath(path);
    const info = await stat(canonical);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
      throw new BootstrapError('data_directory');
    await access(canonical, constants.R_OK | constants.W_OK | constants.X_OK);
    return canonical;
  } catch (error) {
    throw new BootstrapError('data_directory', { cause: error });
  }
}
export function listener(environment: BackendEnvironment): BackendConfiguration['listen'] {
  const host = environment.BEETLE_LISTEN_HOST ?? '127.0.0.1';
  const text = environment.BEETLE_LISTEN_PORT ?? '4311';
  if (!['127.0.0.1', '::1', '0.0.0.0'].includes(host) || !/^[1-9][0-9]{0,4}$/.test(text))
    throw new BootstrapError('listener');
  const port = Number(text);
  if (port > 65535) throw new BootstrapError('listener');
  return Object.freeze({ host, port });
}
/**
 * Decision 035: `0.0.0.0` is reserved for the private container network behind the bundled
 * frontend proxy, so its TCP peer is always that proxy; any other listener trusts its peer.
 */
export function listenerIngress(host: string): 'socket' | 'loopback-proxy' {
  return host === '0.0.0.0' ? 'loopback-proxy' : 'socket';
}
/** Decision 032: an origin on another host needs explicit network access and HTTPS. */
export function originAccess(value: string | undefined, origin: string): 'local' | 'network' {
  const mode = value ?? 'local';
  if (mode !== 'local' && mode !== 'network') throw new BootstrapError('configuration');
  try {
    captureLocalExternalOrigin(origin, mode);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
  return mode;
}
/** True for a loopback origin; any other origin needs network access. */
export { loopbackOrigin };
/** Decision 049: the installer writes the artefact move fact this backend reads. */
export { ARTEFACT_MOVE_FACT_NAME, artefactMove, readMovedOutputs } from './output-runtime/move-fact.js';
/** The access an installer-validated origin implies, for offline validation and migration. */
export function originAccessFor(origin: string): 'local' | 'network' {
  return loopbackOrigin(origin) ? 'local' : 'network';
}
/** Offline callers (installer, recovery) never sign anyone in, so they do not read BEETLE_OIDC_*. */
async function oidcConfiguration(environment: BackendEnvironment, access: 'local' | 'network', origin: string) {
  try {
    return await readOidcSettings(environment, access, origin);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
async function agentConnection(path: string, installationId: string, receipt: unknown) {
  try {
    return await loadAgentConfiguration(path, installationId, receipt);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
async function linkConfiguration(environment: BackendEnvironment, agentConfig: string, receipt: unknown) {
  try {
    return await agentLinkSettings(environment, dirname(agentConfig), receipt);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
export function rawLogDays(value: string | undefined): number {
  try {
    return captureNativeLogDays(value);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
/**
 * Decision 044: the environment must match the selector's store binding; the result names the
 * external artefact store, and is empty while artefacts are local. Offline callers (the
 * installer and recovery) only validate the recorded binding: setup compares its
 * own environment (`installedRequest`). The marker object is checked when the store opens.
 */
function recordedBinding(receipt: unknown, installationId: string): StoreBinding | undefined {
  try {
    return recordedStores(receipt, installationId);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
function storeSelection(
  environment: BackendEnvironment,
  recorded: StoreBinding | undefined,
  offline: boolean,
): { readonly artefactStore?: ArtefactStoreBinding } {
  try {
    if (offline) return recorded?.artefacts ? { artefactStore: recorded.artefacts } : {};
    const selection = compareStoreBinding(artefactStoreSettings(environment), recorded);
    return selection.kind === 'external' ? { artefactStore: selection.artefacts } : {};
  } catch (error) {
    const code = error instanceof StoreBindingError ? error.code : 'configuration';
    throw new BootstrapError(code, { cause: error });
  }
}
/**
 * Plan P5: the metadata store. SQLite unless the selector records a Postgres binding that the
 * environment matches; `BEETLE_DATABASE_URL` on a SQLite installation refuses (`not_moved`).
 * Offline callers (installer, recovery) never open it: the installer refuses such a selector.
 */
async function metadataStore(
  environment: BackendEnvironment,
  recorded: StoreBinding | undefined,
  workerUrl: URL,
  offline: boolean,
): Promise<PostgresMetadataLocation | undefined> {
  if (offline) return undefined;
  try {
    const selected = selectMetadataStore(environment, recorded?.metadata);
    return selected
      ? await postgresLocation(environment, selected, new URL('./postgres-helper.js', workerUrl))
      : undefined;
  } catch (error) {
    throw new BootstrapError(error instanceof MetadataStoreError ? error.code : 'configuration', { cause: error });
  }
}
/** Decision 049: an artefact store move that has not switched the binding refuses every start. */
async function storeMoveSettled(directory: string): Promise<void> {
  let fact;
  try {
    fact = await readArtefactMove(directory);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
  if (fact?.state === 'copying') throw new BootstrapError('store_move_required');
}
function fenceFor(receipt: unknown): string | null {
  try {
    return upgradeFenced(receipt);
  } catch (error) {
    throw new BootstrapError('configuration', { cause: error });
  }
}
function localAccessOf(environment: BackendEnvironment): 'paired' | 'automatic' {
  const localAccess = environment.BEETLE_LOCAL_ACCESS ?? 'automatic';
  if (localAccess !== 'paired' && localAccess !== 'automatic') throw new BootstrapError('configuration');
  return localAccess;
}
function originOf(environment: BackendEnvironment) {
  const externalOrigin = environment.BEETLE_EXTERNAL_ORIGIN;
  if (!externalOrigin || externalOrigin.length > 2048) throw new BootstrapError('configuration');
  const mcpOrigin = environment.BEETLE_MCP_ORIGIN || externalOrigin;
  // Loopback or HTTPS, in canonical form, whatever the access mode.
  originAccess('network', mcpOrigin);
  return { externalOrigin, mcpOrigin, originMode: originAccess(environment.BEETLE_ACCESS, externalOrigin) };
}
/** A file the operator names is only read; otherwise the key lives beside the data it is backed up apart from. */
function secretsKey(environment: BackendEnvironment, directory: string) {
  const named = environment.BEETLE_SECRETS_KEY_FILE;
  return named ? { path: named, provided: true } : { path: join(directory, 'secrets.key'), provided: false };
}
/** Installation-owned config and private existing data root only. No guessed
 * machine capacity: actual source observations are published after startup.
 *
 * `offline` is given by the installer and recovery, which validate the recorded store binding
 * instead of comparing it with their own environment (decision 044). `baseline` also supplies
 * the receipt to validate in place of the current one.
 */
export async function loadBackendConfiguration(
  environment: BackendEnvironment,
  workerUrl: URL,
  offline?: { readonly baseline?: true; readonly receipt?: unknown },
): Promise<BackendConfiguration> {
  const listen = listener(environment);
  const localAccess = localAccessOf(environment);
  const config = absolute(environment.BEETLE_CONFIG_FILE);
  const agentConfig = absolute(environment.BEETLE_AGENT_CONFIG_FILE);
  const root = absolute(environment.BEETLE_DATA_DIR);
  const { externalOrigin, mcpOrigin, originMode } = originOf(environment);
  const oidc = offline ? undefined : await oidcConfiguration(environment, originMode, externalOrigin);
  const receipt = offline?.baseline
    ? { value: offline.receipt, assertCurrent: async () => undefined }
    : await captureInstallationReceipt(config, environment.BEETLE_INSTALLATION_RECEIPT_FILE).catch((error) => {
        throw new BootstrapError('configuration', { cause: error });
      });
  const record = await readInstallation(config, receipt.value);
  const recorded = recordedBinding(receipt.value, record.id);
  const stores = storeSelection(environment, recorded, offline !== undefined);
  const postgres = await metadataStore(environment, recorded, workerUrl, offline !== undefined);
  const directory = await dataDirectory(root);
  await storeMoveSettled(directory);
  const connection = await agentConnection(agentConfig, record.id, receipt.value);
  const agentLink = offline ? undefined : await linkConfiguration(environment, agentConfig, receipt.value);
  const fenced = fenceFor(receipt.value);
  const release = installedRelease(environment.BEETLE_RELEASE);
  const nativeLogDays = rawLogDays(environment.BEETLE_K6_RAW_LOG_DAYS);
  return Object.freeze({
    listen,
    application: {
      ...(fenced ? { upgradeFence: fenced } : {}),
      ...(release ? { release } : {}),
      ...stores,
      ...(agentLink ? { agentLink } : {}),
      externalOrigin,
      mcpOrigin,
      nativeLogDays,
      secretsKey: secretsKey(environment, directory),
      access: originMode,
      ...(oidc ? { oidc } : {}),
      ingress: listenerIngress(listen.host),
      configurationCheck: receipt.assertCurrent,
      recoveryControl: { path: join(directory, 'recovery-control.sqlite'), installationId: record.id },
      localAccess,
      inputsDirectory: join(directory, 'inputs'),
      upgradeControl: directory,
      agent: { connection, dataRoot: directory },
      metadata: {
        path: join(directory, 'metadata.sqlite'),
        workerUrl,
        installation: record,
        runtime: null,
        ...(postgres ? { postgres } : {}),
      },
    },
  });
}
