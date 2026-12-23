import {
  recordedSensorPolicy,
  selectInstalledConfiguration,
  withSensorPolicy,
} from '@beetle/contracts/installation-generation';
import { captureInstallationReceipt, receiptDigest } from './installation-receipt.js';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { PinnedImages, UnixDockerTransport } from '../backends/docker/index.js';
import { objectStoreFromEnvironment } from '../engine-report/index.js';
import type { ObjectStoreSettings } from '../engine-report/index.js';
import { openInstalledProviders, readPrivateFile } from '../providers/index.js';
import { withRunnerAuth } from './runner-auth.js';
import type { InstalledProviders } from '../providers/index.js';
import { absolutePath, installedConfiguration } from './installed-config.js';
import { AgentConfigurationError } from './configuration-types.js';
import type { AgentEnvironment, LoadedAgentConfiguration } from './configuration-types.js';

function check(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AgentConfigurationError();
}
async function journalDirectory(path: string): Promise<string> {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0 ||
    (await realpath(path)) !== path
  ) {
    throw new AgentConfigurationError();
  }
  await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
  return path;
}
function configPath(environment: AgentEnvironment): string {
  const descriptor = Object.getOwnPropertyDescriptor(environment, 'BEETLE_AGENT_CONFIG_FILE');
  if (!descriptor || !('value' in descriptor)) throw new AgentConfigurationError();
  return absolutePath(descriptor.value);
}
/** Shared startup/probe configuration selection; never opens credential/providers/journal. */
export async function readInstalledConfiguration(
  environment: AgentEnvironment,
  signal?: AbortSignal,
  offline?: { readonly baseline: true; readonly receipt?: unknown },
) {
  const path = configPath(environment);
  const receipt = offline?.baseline
    ? { value: offline.receipt, assertCurrent: async () => undefined }
    : await captureInstallationReceipt(path, environment.BEETLE_INSTALLATION_RECEIPT_FILE);
  const content = await readPrivateFile(path, 262_144, signal);
  check(signal);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(content);
  const selected =
    receipt.value === undefined
      ? (JSON.parse(text) as unknown)
      : selectInstalledConfiguration(receipt.value, 'agent.json', text, receiptDigest);
  const config = installedConfiguration(selected);
  // The selector's sensor policy (set offline by `setup capacity`) replaces the request's.
  const sensors = recordedSensorPolicy(receipt.value);
  if (sensors) config.configuration = withSensorPolicy(config.configuration, sensors);
  return { config, receipt };
}
/** Private installation files only. No env interpolation, guessed images/capacity or secret defaults. */
export async function loadAgentConfiguration(
  environment: AgentEnvironment,
  workerUrl: URL,
  signal?: AbortSignal,
  offline?: { readonly baseline: true; readonly receipt?: unknown },
): Promise<LoadedAgentConfiguration> {
  let providers: InstalledProviders | undefined;
  try {
    check(signal);
    const { config, receipt } = await readInstalledConfiguration(environment, signal, offline);
    const directory = await journalDirectory(config.journalDirectory);
    check(signal);
    const raw = await readPrivateFile(config.credentialFile, 128, signal);
    check(signal);
    const credential = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    raw.fill(0);
    if (!/^[A-Za-z0-9_-]{43,128}$/u.test(credential)) throw new AgentConfigurationError();
    providers = await openInstalledProviders({ configuration: config.providers, environment });
    check(signal);
    const owned = providers;
    const docker = new PinnedImages(new UnixDockerTransport(config.dockerSocket), config.localImages);
    return Object.freeze({
      runtime: {
        configurationCheck: receipt.assertCurrent,
        journal: { path: join(directory, 'journal.sqlite'), workerUrl },
        installation: config.installation,
        transport: docker,
        catalog: config.catalog,
        configuration: config.configuration,
        providers: owned,
        engineProvider: await withRunnerAuth(config.engineProvider, environment, signal),
        ...(environment.BEETLE_AGENT_LINK_FILE
          ? { receivedInputRoot: config.providers.inputRoot }
          : { releaseDigests: docker.releaseDigests, ...artefactStore(environment) }),
        credential,
        minimumFreeBytes: config.minimumFreeBytes,
        ...(signal ? { signal } : {}),
      },
      listen: Object.freeze(config.listen),
      close: () => owned.close(),
    });
  } catch (error) {
    await providers?.close();
    throw new AgentConfigurationError({ cause: error });
  }
}
/**
 * Only a remote agent has a link file. It is sent its inputs, never uses a store (decision 078) and is not asked
 * what its images are: the backend goes by the bundled agent's word alone.
 */
function artefactStore(environment: AgentEnvironment): { objectStore?: ObjectStoreSettings } {
  const objectStore = objectStoreFromEnvironment(environment);
  return objectStore ? { objectStore } : {};
}
