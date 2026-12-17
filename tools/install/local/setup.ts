import { captureGeneration } from '@beetle/contracts/installation-generation';
import { join, dirname } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { configNames } from '../src/configuration.js';
import { lstat, realpath } from 'node:fs/promises';
import { canonical, digest, fields } from '../src/capture.js';
import { ProvisionError } from '../types.js';
import type { LocalIdentity, LocalOptions } from './config.js';
import { deployment } from './config.js';
import { absent, LocalFiles } from './files.js';
import type { Operation } from './files.js';
import { STORAGE_PROBE_FILES, STORAGE_PROBE_PREFIX } from '../src/storage.js';
import { validRelease } from '../src/release.js';

function recovery(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
/** Optional receipt fields: the installer records its release in the selector only, never the baseline. */
const optionalFields = (receipt: unknown, selector: boolean): string[] =>
  (selector ? ['generation', 'release'] : ['generation']).filter((name) => Object.hasOwn(receipt as object, name));
/** The selector is version 1 up to 2.2.1, then 2, then 3 (`upgrade/state.ts`); the baseline stays 1. */
const receiptVersion = (version: unknown, selector: boolean) =>
  version === 1 || (selector && (version === 2 || version === 3));
function receiptDigests(raw: string, request: string, selector: boolean): Record<string, unknown> {
  const receipt: unknown = JSON.parse(raw);
  fields(receipt, [
    'version',
    'operationId',
    'installationId',
    'requestDigest',
    'phase',
    'authority',
    'configDigests',
    ...optionalFields(receipt, selector),
  ]);
  if (Object.hasOwn(receipt, 'release')) recovery(validRelease(receipt.release));
  recovery(
    receiptVersion(receipt.version, selector) &&
      receipt.phase === 'ready' &&
      receipt.requestDigest === digest(canonical(JSON.parse(request))),
  );
  for (const id of [receipt.operationId, receipt.installationId, receipt.authority])
    recovery(validatePrimitive('uuid', id).ok);
  fields(receipt.configDigests, configNames);
  for (const hash of Object.values(receipt.configDigests))
    recovery(typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash));
  if (Object.hasOwn(receipt, 'generation'))
    captureGeneration(receipt.generation, String(receipt.installationId), String(receipt.requestDigest), digest);
  return receipt.configDigests;
}
/** mkdtemp's six-character suffix; nothing else under that prefix is a probe. */
const probeName = (name: string) =>
  name.startsWith(STORAGE_PROBE_PREFIX) && /^[A-Za-z0-9]{6}$/u.test(name.slice(STORAGE_PROBE_PREFIX.length));
/**
 * The storage probe runs in `data/` after these checks. A probe interrupted before its own
 * cleanup leaves one directory there; only that exact shape is removed, so the exact-name
 * checks below stay strict for every other entry.
 */
async function removeStaleProbes(files: LocalFiles, root: string): Promise<void> {
  for (const name of await files.names(root, 8))
    if (probeName(name)) await files.removeProbe(root, name, STORAGE_PROBE_FILES);
}
async function installation(files: LocalFiles, root: string, request: string): Promise<'fresh' | 'ready'> {
  await removeStaleProbes(files, root);
  const names = await files.names(root, 4);
  if (names.length === 0) return 'fresh';
  recovery(
    names.length === 4 && ['installation.json', 'config', 'backend', 'agent'].every((name) => names.includes(name)),
  );
  for (const name of ['config', 'backend', 'agent']) await files.directory(join(root, name), false);
  const original = await files.read(join(root, 'installation.json'));
  const hashes = receiptDigests(original, request, false);
  const current = await files.read(join(root, 'config/configuration-state.json'));
  const selectedHashes = receiptDigests(current, request, true);
  recovery(canonical(hashes) === canonical(selectedHashes));
  const selectedBase = JSON.parse(current) as Record<string, unknown>;
  delete selectedBase.generation;
  delete selectedBase.release;
  recovery(canonical({ ...selectedBase, version: 1 }) === canonical(JSON.parse(original)));
  const config = join(root, 'config');
  const actual = await files.names(config, configNames.length + 1);
  recovery(
    actual.length === configNames.length + 1 &&
      actual.includes('configuration-state.json') &&
      configNames.every((name) => actual.includes(name)),
  );
  for (const name of configNames) recovery(digest(await files.read(join(config, name))) === hashes[name]);
  return 'ready';
}
async function prepareDirectory(files: LocalFiles, directory: string): Promise<void> {
  recovery((await realpath(dirname(directory))) === dirname(directory));
  let create = false;
  try {
    await lstat(directory);
  } catch (cause) {
    if (!absent(cause)) throw cause;
    create = true;
  }
  await files.directory(directory, create);
}
async function configure(files: LocalFiles, options: LocalOptions): Promise<'created' | 'unchanged'> {
  const directory = options.directory;
  const names = await files.names(directory, 2);
  const expected = deployment(options);
  const setup = join(directory, 'setup');
  const data = join(directory, 'data');
  if (names.length === 0) {
    await files.directory(setup, true);
    await files.directory(data, true);
    for (const [name, value] of expected) await files.write(join(setup, name), value);
    return 'created';
  }
  recovery(names.length === 2 && names.includes('setup') && names.includes('data'));
  await files.directory(setup, false);
  await files.directory(data, false);
  const actual = await files.names(setup, 3);
  recovery(actual.length === 3 && [...expected.keys()].every((name) => actual.includes(name)));
  for (const [name, value] of expected) {
    if ((await files.read(join(setup, name))) !== value) throw new ProvisionError('conflict');
  }
  return 'unchanged';
}
/** Finite config IO; failures preserve all exclusive creations for explicit recovery. */
export async function prepareLocalDeployment(options: LocalOptions, operation: Operation): Promise<string> {
  const files = new LocalFiles(options, operation);
  try {
    await prepareDirectory(files, options.directory);
    const status = await configure(files, options);
    const state = await installation(files, join(options.directory, 'data'), deployment(options).get('request.json')!);
    return `local_${status}_${state}`;
  } finally {
    await files.close();
  }
}
/** `check-storage`: verifies the private deployment and `data/` directories; returns `data/`. */
export async function localDataDirectory(identity: LocalIdentity, operation: Operation): Promise<string> {
  const files = new LocalFiles(identity, operation);
  try {
    await files.directory(identity.directory, false);
    const data = join(identity.directory, 'data');
    await files.directory(data, false);
    return data;
  } finally {
    await files.close();
  }
}
