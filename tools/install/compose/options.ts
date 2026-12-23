import { isIP } from 'node:net';
import { isAbsolute, join, normalize } from 'node:path';
import { loopbackOrigin, originAccess } from '../../../app/src/bootstrap/configuration.js';
import type { StarterOptions } from '../starter.js';
import { ProvisionError } from '../types.js';
import type { ImageNames } from '../types.js';
import { artefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import type { ArtefactStoreSettings } from '../../../app/src/bootstrap/store-binding.js';
import { engineProviderFromEnvironment } from '../../../agent/src/engine-provider/index.js';
const names = [
  'BEETLE_COMPOSE_HOME',
  'BEETLE_COMPOSE_INSTANCE',
  'BEETLE_COMPOSE_PORT',
  'BEETLE_COMPOSE_AGENT_IMAGE',
  'BEETLE_COMPOSE_BACKEND_IMAGE',
  'BEETLE_COMPOSE_ENGINE_IMAGE',
  'BEETLE_COMPOSE_EXPORT_IMAGE',
  'BEETLE_COMPOSE_ORIGIN',
  'BEETLE_COMPOSE_BIND',
  'BEETLE_COMPOSE_ACCESS',
  'BEETLE_COMPOSE_HOST_HOME',
] as const;
type Values = Readonly<Record<(typeof names)[number], string | undefined>>;
/**
 * Decision 032. The browser origin defaults to the loopback port; any origin or bind address on
 * another host needs `BEETLE_ACCESS=network`, an HTTPS origin and an IPv4 bind literal. The bind
 * address is Compose-only (port publishing) and never enters the installation request.
 */
export function composeAccess(values: Values, port: string) {
  const loopbackDefault = `http://127.0.0.1:${port}`;
  const access = values.BEETLE_COMPOSE_ACCESS || 'local';
  const bind = values.BEETLE_COMPOSE_BIND || '127.0.0.1';
  const origin = values.BEETLE_COMPOSE_ORIGIN || loopbackDefault;
  if (isIP(bind) !== 4) throw new ProvisionError('invalid_input');
  requireNetwork(access, loopbackOrigin(origin), bind.startsWith('127.'));
  try {
    if (new URL(origin).origin !== origin) throw new Error('Noncanonical origin');
    originAccess(access, origin);
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
  return { externalOrigin: origin, loopbackDefault, access: access as 'local' | 'network' };
}
function requireNetwork(access: string, localOrigin: boolean, localBind: boolean): void {
  if (access !== 'local' && access !== 'network') throw new ProvisionError('invalid_input');
  if (localOrigin && localBind) return;
  if (access !== 'network') throw new ProvisionError('network_access_required');
  // A non-loopback bind serves browsers on another host, whose Host must match the origin.
  if (!localBind && localOrigin) throw new ProvisionError('invalid_input');
}
/** Only explicit Compose packaging values are captured; credentials are generated later. */
export function composeOptions(environment: Readonly<Record<string, string | undefined>>) {
  const values = Object.fromEntries(names.map((name) => [name, environment[name]])) as Values;
  const home = values.BEETLE_COMPOSE_HOME;
  const instance = values.BEETLE_COMPOSE_INSTANCE;
  const port = values.BEETLE_COMPOSE_PORT;
  if (
    typeof home !== 'string' ||
    typeof instance !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,47}$/.test(instance) ||
    typeof port !== 'string' ||
    !/^[1-9][0-9]{0,4}$/.test(port) ||
    Number(port) > 65535
  )
    throw new ProvisionError('invalid_input');
  const agentImage = values.BEETLE_COMPOSE_AGENT_IMAGE;
  const engineImage = values.BEETLE_COMPOSE_ENGINE_IMAGE;
  const exportEngineImage = values.BEETLE_COMPOSE_EXPORT_IMAGE;
  if (!agentImage || !engineImage || !exportEngineImage) throw new ProvisionError('invalid_input');
  const { externalOrigin, loopbackDefault, access } = composeAccess(values, port);
  const options: StarterOptions = {
    root: join(home, 'data'),
    uid: 1000,
    gid: 1000,
    externalOrigin,
    agentOrigin: 'http://agent:4312',
    dockerSocket: '/var/run/docker.sock',
    agentContainer: `beetle-${instance}-agent`,
    agentImage,
    agentIdentity: 'socket-group-drop-v1',
    engineImage,
    exportEngineImage,
    targetNetwork: `beetle-${instance}-targets`,
    ...engineProviderOption(environment),
  };
  const hostHome = hostHomeOf(values.BEETLE_COMPOSE_HOST_HOME);
  const storeEnvironment = composeStoreEnvironment(environment);
  return { home, options, access, loopbackDefault, instance, hostHome, storeEnvironment, ...backendImageOf(values) };
}
/** Decision 061: `BEETLE_ENGINE_PROVIDER` and `BEETLE_ECS_*` choose `ecs` at first setup; unset keeps `docker`. */
function engineProviderOption(environment: Readonly<Record<string, string | undefined>>) {
  try {
    const engineProvider = engineProviderFromEnvironment(environment);
    return engineProvider ? { engineProvider } : {};
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
}
/** The backend image only starts the upgrade's health check; older Compose files lack it. */
function backendImageOf(values: Values): { backendImage?: string } {
  const image = values.BEETLE_COMPOSE_BACKEND_IMAGE;
  return image ? { backendImage: image } : {};
}
/** Optional read-only host view of BEETLE_HOME, checked for pre-volume data (decision 037). */
function hostHomeOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!isAbsolute(value) || normalize(value) !== value || value === '/') throw new ProvisionError('invalid_input');
  return value;
}
/** The image references Compose was started with, by role (decision 040). */
export function composeImages(options: StarterOptions): ImageNames {
  return {
    agent: options.agentImage,
    engine: options.engineImage,
    ...(options.exportEngineImage !== undefined ? { export: options.exportEngineImage } : {}),
  };
}
/**
 * Decision 044: the artefact store that `docker-compose.yml` passes to setup (BEETLE_S3_*),
 * redacted, or null. Malformed settings are `invalid_input` with a fixed hint.
 */
export function composeStores(environment: object): ArtefactStoreSettings | null {
  try {
    return artefactStoreSettings(environment);
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
}
/** The names `docker-compose.yml` passes to setup and the backend, in its order. */
const storeNames = [
  'BEETLE_S3_BUCKET',
  'BEETLE_S3_ENDPOINT',
  'BEETLE_S3_REGION',
  'BEETLE_S3_PREFIX',
  'BEETLE_S3_FORCE_PATH_STYLE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_REGION',
] as const;
/** Plan P7: the metadata database's names, passed when `BEETLE_DATABASE_URL` is set. */
const databaseNames = ['BEETLE_DATABASE_URL', 'BEETLE_DATABASE_PASSWORD_FILE', 'BEETLE_DATABASE_CA_FILE'] as const;
/**
 * Decision 044: the store environment the upgrade's candidate backend starts with, as
 * `NAME=value` entries, so it compares and reaches the bound stores as the Compose backend does:
 * BEETLE_S3_* and the AWS chain with `BEETLE_S3_BUCKET`, BEETLE_DATABASE_* with
 * `BEETLE_DATABASE_URL` (plan P7). A set name passes on unchanged, an empty one counts as unset.
 * Held in memory only: never printed, recorded or part of the request.
 */
export function composeStoreEnvironment(environment: Readonly<Record<string, string | undefined>>): readonly string[] {
  const names = [
    ...(environment.BEETLE_S3_BUCKET ? storeNames : []),
    ...(environment.BEETLE_DATABASE_URL ? databaseNames : []),
  ];
  const entries: string[] = [];
  for (const name of names) {
    const value = environment[name];
    if (!value) continue;
    if (value.length > 4096 || value.includes('\0')) throw new ProvisionError('invalid_input');
    entries.push(`${name}=${value}`);
  }
  return Object.freeze(entries);
}
