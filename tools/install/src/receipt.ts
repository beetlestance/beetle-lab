import {
  captureGeneration,
  INSTALLATION_RECEIPT_BYTES,
  recordedSensorPolicy,
} from '@beetle/contracts/installation-generation';
import type { ConfigurationGeneration, SensorPolicySelector } from '@beetle/contracts/installation-generation';
import { validatePrimitive } from '@beetle/contracts';
import { ProvisionError } from '../types.js';
import { canonical, digest, fields } from './capture.js';
import type { Captured } from './capture.js';
import type { PrivateFiles } from './files.js';
import { configNames, configurationStatePath } from './configuration.js';
import { join } from 'node:path';
import { captureOriginSelector } from './origin-selector.js';
import type { OriginSelector } from './origin-selector.js';
import { captureRecordedImages } from './image-names.js';
import type { RecordedImages } from './image-names.js';
import { validRelease } from './release.js';
import { captureStoreBinding } from '../../../app/src/bootstrap/store-binding.js';
import type { StoreBinding } from '../../../app/src/bootstrap/store-binding.js';

/**
 * The selector's format version (decision 043, Rule 1): 2 may carry `stores` (decision 044),
 * 3 may also carry `sensors` (Resources plan R4); the upgrade's `state` steps move older
 * selectors to it. The baseline receipt stays 1.
 */
export const SELECTOR_VERSION = 3;

export interface Receipt {
  version: 1 | 2 | 3;
  operationId: string;
  installationId: string;
  requestDigest: string;
  phase: 'initializing' | 'ready';
  authority: string | null;
  configDigests: Record<string, string>;
  generation?: ConfigurationGeneration;
  /** Offline upgrade operation awaiting activation; only the selector carries it. */
  upgradeFence?: string;
  /** Changed serving origin (decision 032 amendment); only the selector carries it. */
  origin?: OriginSelector;
  /** Image references the request digest was recorded with (decision 040); only the selector carries it. */
  imageNames?: RecordedImages;
  /** Release that installed or last upgraded the installation; only the selector carries it. */
  release?: string;
  /** External store binding (decision 044); only a version 2 or later selector carries it, never for local stores. */
  stores?: StoreBinding;
  /** Required sensors and thermal limit set by `setup capacity`; only a version 3 selector carries it. */
  sensors?: SensorPolicySelector;
}
const optional = (value: unknown, name: string): string[] =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, name) ? [name] : [];
export const jsonBytes = (value: unknown): Uint8Array => Buffer.from(canonical(value));
export function parse(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}
function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
const receiptVersion = (version: unknown, role: 'baseline' | 'selector') =>
  version === 1 || (role === 'selector' && (version === 2 || version === SELECTOR_VERSION));
/** `baseline`: `installation.json`, always version 1; `selector`: `configuration-state.json`, 1 to 3. */
export function captureReceipt(value: unknown, c: Captured, role: 'baseline' | 'selector'): Receipt {
  fields(value, [
    'version',
    'operationId',
    'installationId',
    'requestDigest',
    'phase',
    'authority',
    'configDigests',
    ...optional(value, 'generation'),
    ...optional(value, 'upgradeFence'),
    ...optional(value, 'origin'),
    ...optional(value, 'imageNames'),
    ...optional(value, 'release'),
    ...optional(value, 'stores'),
    ...optional(value, 'sensors'),
  ]);
  valid(receiptVersion(value.version, role) && value.phase === 'ready');
  if (Object.hasOwn(value, 'upgradeFence'))
    valid(validatePrimitive('uuid', value.upgradeFence).ok && Object.hasOwn(value, 'generation'));
  valid(
    validatePrimitive('uuid', value.operationId).ok &&
      validatePrimitive('uuid', value.installationId).ok &&
      validatePrimitive('uuid', value.authority).ok,
  );
  valid(value.requestDigest === c.requestDigest);
  fields(value.configDigests, configNames);
  for (const hash of Object.values(value.configDigests))
    valid(typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash));
  selectorFields(value);
  if (Object.hasOwn(value, 'generation'))
    captureGeneration(value.generation, String(value.installationId), c.requestDigest, digest);
  return value as unknown as Receipt;
}
/** Selector-only fields written by `setup origin` (decision 033) and the upgrade fence (decision 040). */
function selectorFields(value: Record<string, unknown>): void {
  if (Object.hasOwn(value, 'origin')) captureOriginSelector(value.origin);
  if (Object.hasOwn(value, 'imageNames')) captureRecordedImages(value.imageNames);
  if (Object.hasOwn(value, 'release')) valid(validRelease(value.release));
  try {
    if (Object.hasOwn(value, 'stores')) {
      valid(value.version === 2 || value.version === SELECTOR_VERSION);
      captureStoreBinding(value.stores, String(value.installationId));
    }
    recordedSensorPolicy(value);
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
}
export async function readReceipt(c: Captured, files: PrivateFiles): Promise<Receipt> {
  try {
    const baseline = captureReceipt(
      parse(await files.read(join(c.request.root, 'installation.json'), INSTALLATION_RECEIPT_BYTES)),
      c,
      'baseline',
    );
    const selected = captureReceipt(
      parse(await files.read(configurationStatePath(c.request.root), INSTALLATION_RECEIPT_BYTES)),
      c,
      'selector',
    );
    for (const key of ['installationId', 'operationId', 'requestDigest', 'authority', 'configDigests'] as const) {
      valid(canonical(baseline[key]) === canonical(selected[key]));
    }
    valid(
      baseline.origin === undefined &&
        baseline.imageNames === undefined &&
        baseline.release === undefined &&
        baseline.stores === undefined &&
        baseline.sensors === undefined,
    );
    return selected;
  } catch (cause) {
    if (cause instanceof ProvisionError && cause.code === 'cleanup') throw cause;
    throw new ProvisionError('recovery_required', { cause });
  }
}
export async function verifyConfigs(c: Captured, files: PrivateFiles, receipt: Receipt): Promise<void> {
  const directory = join(c.request.root, 'config');
  const names = await files.names(directory, [...configNames, 'configuration-state.json']);
  valid(names.length === configNames.length + 1);
  for (const name of configNames) {
    const bytes = await files.read(join(directory, name), name === 'agent-token' ? 128 : 262_144);
    valid(digest(Buffer.from(bytes).toString('utf8')) === receipt.configDigests[name]);
  }
}
