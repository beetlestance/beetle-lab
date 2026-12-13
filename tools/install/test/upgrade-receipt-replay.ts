import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import { ProvisionError } from '../types.js';
import { fields } from '../src/capture.js';
import { readPrivate } from '../upgrade/files.js';

/**
 * The upgrade receipt readers of published releases, frozen: the bodies of
 * `captureUpgradeReceipt` from `git show v2.0.2:tools/install/upgrade/receipt.ts` (the floor)
 * and `v2.1.0`, with only imports and names changed. Their `readUpgradeReceipt`, `setup origin`
 * and `explainUpgradeRequired` read `<upgrade>/receipt.json` through exactly this. Never edit
 * them to match a later receipt: they stand for releases that cannot change.
 */
function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
function capture202(value: unknown): unknown {
  const phases = ['backing_up', 'applying', 'awaiting_activation', 'activated', 'rolling_back', 'rolled_back'];
  const steps = ['configuration', 'journal', 'metadata'];
  function identity(value: unknown): void {
    fields(value, ['pins', 'metadataSchema', 'journalSchema']);
    fields(value.pins, ['agent', 'engines']);
    valid(typeof value.pins.agent === 'string' && Array.isArray(value.pins.engines));
    valid(Number.isSafeInteger(value.metadataSchema) && Number.isSafeInteger(value.journalSchema));
  }
  fields(value, ['version', 'operationId', 'installationId', 'phase', 'from', 'to', 'backup', 'steps', 'updatedAt']);
  valid(value.version === 1 && phases.includes(value.phase as string));
  valid(validatePrimitive('uuid', value.operationId).ok && validatePrimitive('uuid', value.installationId).ok);
  identity(value.from);
  identity(value.to);
  if (value.backup !== null) fields(value.backup, ['manifestDigest', 'entries', 'bytes']);
  valid(Array.isArray(value.steps) && value.steps.every((step) => steps.includes(step as string)));
  return value;
}
const releaseName = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/u;
const validRelease210 = (value: unknown): value is string => typeof value === 'string' && releaseName.test(value);
const optional = (value: unknown, name: string): string[] =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, name) ? [name] : [];
function identity210(value: unknown): void {
  fields(value, ['pins', 'metadataSchema', 'journalSchema', ...optional(value, 'release')]);
  if (Object.hasOwn(value, 'release')) valid(value.release === null || validRelease210(value.release));
  fields(value.pins, ['agent', 'engines']);
  valid(typeof value.pins.agent === 'string' && Array.isArray(value.pins.engines));
  valid(Number.isSafeInteger(value.metadataSchema) && Number.isSafeInteger(value.journalSchema));
}
const phases210 = [
  'backing_up',
  'applying',
  'awaiting_activation',
  'activated',
  'rolling_back',
  'rolled_back',
  'recovery_required',
];
const causes210 = [
  'administrator',
  'candidate_start_failed',
  'backend_not_ready',
  'capabilities_unavailable',
  'protocol_mismatch',
  'authority_mismatch',
  'candidate_stop_failed',
  'backup_invalid',
  'restore_mismatch',
  'images_moved',
];
function outcome210(value: Record<string, unknown>): void {
  if (Object.hasOwn(value, 'cause')) valid(causes210.includes(value.cause as string));
  if (Object.hasOwn(value, 'failedStep'))
    valid(['health', 'rollback', 'activation'].includes(value.failedStep as string));
  valid((value.phase === 'recovery_required') === Object.hasOwn(value, 'failedStep'));
  if (value.phase === 'recovery_required') valid(Object.hasOwn(value, 'cause'));
}
function capture210(value: unknown): unknown {
  const steps = ['configuration', 'journal', 'metadata', 'health'];
  const names = ['version', 'operationId', 'installationId', 'phase', 'from', 'to', 'backup', 'steps', 'updatedAt'];
  const extra = ['health', 'cause', 'failedStep', 'history'].flatMap((name) => optional(value, name));
  fields(value, [...names, ...extra]);
  valid(value.version === 1 && phases210.includes(value.phase as string));
  valid(validatePrimitive('uuid', value.operationId).ok && validatePrimitive('uuid', value.installationId).ok);
  identity210(value.from);
  identity210(value.to);
  if (value.backup !== null) fields(value.backup, ['manifestDigest', 'entries', 'bytes']);
  valid(Array.isArray(value.steps) && value.steps.every((step) => steps.includes(step as string)));
  if (Object.hasOwn(value, 'health')) valid(validateApi('UpgradeHealth', value.health).ok);
  if (Object.hasOwn(value, 'history'))
    valid(
      Array.isArray(value.history) &&
        value.history.length <= 4 &&
        value.history.every((entry) => validateApi('UpgradeHostFailure', entry).ok),
    );
  outcome210(value);
  return value;
}
export const publishedReaders = { '2.0.2': capture202, '2.1.0': capture210 } as const;
export type PublishedRelease = keyof typeof publishedReaders;
/** Accepts parsed receipt JSON as `release` did, or throws `recovery_required`. */
export function captureAs(release: PublishedRelease, value: unknown): unknown {
  try {
    return publishedReaders[release](value);
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
}
/** `readUpgradeReceipt` of `release`: absent is undefined, anything else must pass its capture. */
export async function readAs(release: PublishedRelease, directory: string): Promise<unknown> {
  const bytes = await readPrivate(join(directory, 'receipt.json'), 65_536);
  if (!bytes) return undefined;
  return captureAs(release, JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
}
