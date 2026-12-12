import { join } from 'node:path';
import { validatePrimitive } from '@beetle/contracts';
import { validateApi } from '@beetle/contracts/api';
import { ProvisionError } from '../types.js';
import { canonical, fields } from '../src/capture.js';
import type { ImagePins } from '../src/selection.js';
import { validRelease } from '../src/release.js';
import type { BackupSeal } from './backup.js';
import type { UpgradeHealth } from './health.js';
import type { UpgradeHostRecord } from '../../../app/src/bootstrap/upgrade-host-record.js';
import { privateDirectory, readPrivate, stat, syncDirectory, upgradeNative, writePrivate } from './files.js';

export const phases = [
  'backing_up',
  'applying',
  'awaiting_activation',
  'activated',
  'rolling_back',
  'rolled_back',
  'recovery_required',
] as const;
export type UpgradePhase = (typeof phases)[number];
export const steps = ['configuration', 'journal', 'metadata', 'health'] as const;
export type UpgradeStep = (typeof steps)[number];
export interface UpgradeIdentity {
  /** Recorded release name; null for an installation from before releases were recorded. Absent in older receipts. */
  readonly release?: string | null;
  readonly pins: ImagePins;
  readonly metadataSchema: number;
  readonly journalSchema: number;
}
/** Durable host-side upgrade record; written before any installation change and after each step. */
export interface UpgradeReceipt {
  readonly version: 1;
  readonly operationId: string;
  readonly installationId: string;
  readonly phase: UpgradePhase;
  readonly from: UpgradeIdentity;
  readonly to: UpgradeIdentity;
  readonly backup: BackupSeal | null;
  readonly steps: readonly UpgradeStep[];
  /** The health check of the candidate, once run; absent in older receipts. */
  readonly health?: UpgradeHealth;
  /** Why it was rolled back, or what left it `recovery_required`; fixed codes only. */
  readonly cause?: UpgradeCause;
  /** The step that failed with no way back, under `recovery_required`. */
  readonly failedStep?: FailedStep;
  readonly updatedAt: string;
}
const RECEIPT_BYTES = 65_536;
export const receiptPath = (directory: string) => join(directory, 'receipt.json');
function valid(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
const optional = (value: unknown, name: string): string[] =>
  value !== null && typeof value === 'object' && Object.hasOwn(value, name) ? [name] : [];
const optionalRelease = (value: unknown): string[] => optional(value, 'release');
function identity(value: unknown): void {
  fields(value, ['pins', 'metadataSchema', 'journalSchema', ...optionalRelease(value)]);
  if (Object.hasOwn(value, 'release')) valid(value.release === null || validRelease(value.release));
  fields(value.pins, ['agent', 'engines']);
  valid(typeof value.pins.agent === 'string' && Array.isArray(value.pins.engines));
  valid(Number.isSafeInteger(value.metadataSchema) && Number.isSafeInteger(value.journalSchema));
}
export type UpgradeCause = NonNullable<UpgradeHostRecord['cause']>;
export type FailedStep = NonNullable<UpgradeHostRecord['failedStep']>;
const causes: readonly UpgradeCause[] = [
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
const failedSteps: readonly FailedStep[] = ['health', 'rollback', 'activation'];
/** Cause and failed step use the host record's closed codes; a failed step only under `recovery_required`. */
function outcome(value: Record<string, unknown>): void {
  if (Object.hasOwn(value, 'cause')) valid(causes.includes(value.cause as UpgradeCause));
  if (Object.hasOwn(value, 'failedStep')) valid(failedSteps.includes(value.failedStep as FailedStep));
  valid((value.phase === 'recovery_required') === Object.hasOwn(value, 'failedStep'));
  if (value.phase === 'recovery_required') valid(Object.hasOwn(value, 'cause'));
}
export function captureUpgradeReceipt(value: unknown): UpgradeReceipt {
  const names = ['version', 'operationId', 'installationId', 'phase', 'from', 'to', 'backup', 'steps', 'updatedAt'];
  fields(value, [...names, ...['health', 'cause', 'failedStep'].flatMap((name) => optional(value, name))]);
  valid(value.version === 1 && phases.includes(value.phase as UpgradePhase));
  valid(validatePrimitive('uuid', value.operationId).ok && validatePrimitive('uuid', value.installationId).ok);
  identity(value.from);
  identity(value.to);
  if (value.backup !== null) fields(value.backup, ['manifestDigest', 'entries', 'bytes']);
  valid(Array.isArray(value.steps) && value.steps.every((step) => steps.includes(step as UpgradeStep)));
  if (Object.hasOwn(value, 'health')) valid(validateApi('UpgradeHealth', value.health).ok);
  outcome(value);
  return value as unknown as UpgradeReceipt;
}
export async function readUpgradeReceipt(directory: string): Promise<UpgradeReceipt | undefined> {
  const bytes = await readPrivate(receiptPath(directory), RECEIPT_BYTES);
  if (!bytes) return undefined;
  try {
    return captureUpgradeReceipt(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch (cause) {
    throw new ProvisionError('recovery_required', { cause });
  }
}
export async function writeUpgradeReceipt(
  directory: string,
  receipt: Omit<UpgradeReceipt, 'updatedAt'>,
): Promise<UpgradeReceipt> {
  const value = captureUpgradeReceipt({ ...receipt, updatedAt: new Date().toISOString() });
  await writePrivate(receiptPath(directory), Buffer.from(canonical(value)));
  return value;
}
export const terminal = (receipt: UpgradeReceipt | undefined): boolean =>
  receipt === undefined || receipt.phase === 'activated' || receipt.phase === 'rolled_back';
export const operationDirectory = (directory: string, operationId: string) => join(directory, operationId);
/** Moves a finished receipt beside its operation's backup so a new upgrade starts clean. */
export async function archiveUpgradeReceipt(directory: string, receipt: UpgradeReceipt): Promise<void> {
  valid(terminal(receipt));
  const target = operationDirectory(directory, receipt.operationId);
  await privateDirectory(target, true);
  valid(!(await stat(join(target, 'receipt.json'))));
  await upgradeNative.rename(receiptPath(directory), join(target, 'receipt.json'));
  await syncDirectory(directory);
  await syncDirectory(target);
}
