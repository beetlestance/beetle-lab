import { randomUUID } from 'node:crypto';
import { open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Backend-owned upgrade control in the private data directory: the drain an administrator
 * started in the app, and the operations activated in the app. Only the serving backend
 * writes it, by atomic replace; the host tool reads it cold. It is part of the cold backup,
 * so a rollback restores the drain and activations as they were.
 */
export const UPGRADE_CONTROL_FILE = 'upgrade-control.json';
/** Format version of the file; a change is a numbered upgrade step (decision 043). */
export const UPGRADE_CONTROL_VERSION = 1;
const MAXIMUM_BYTES = 4096;
export const MAXIMUM_ACTIVATIONS = 8;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface UpgradeDrain {
  readonly operationId: string;
  readonly startedAt: string;
}
export interface UpgradeActivation {
  readonly operationId: string;
  readonly activatedAt: string;
}
export interface UpgradeControl {
  readonly version: 1;
  readonly drain: UpgradeDrain | null;
  readonly activations: readonly UpgradeActivation[];
}
export const emptyUpgradeControl: UpgradeControl = Object.freeze({
  version: 1,
  drain: null,
  activations: Object.freeze([]),
});

export class UpgradeControlError extends Error {
  constructor() {
    super('Invalid upgrade control');
    this.name = 'UpgradeControlError';
  }
}
function invalid(): never {
  throw new UpgradeControlError();
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  const actual = Object.keys(value).sort();
  if (actual.length !== keys.length || actual.some((key, index) => key !== [...keys].sort()[index])) invalid();
  return value as Record<string, unknown>;
}
function operation(value: unknown): string {
  return typeof value === 'string' && uuid.test(value) ? value : invalid();
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 32) invalid();
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value ? value : invalid();
}
function drainOf(value: unknown): UpgradeDrain | null {
  if (value === null) return null;
  const row = record(value, ['operationId', 'startedAt']);
  return Object.freeze({ operationId: operation(row.operationId), startedAt: timestamp(row.startedAt) });
}
function activationsOf(value: unknown): readonly UpgradeActivation[] {
  if (!Array.isArray(value) || value.length > MAXIMUM_ACTIVATIONS) invalid();
  const rows = value.map((item) => {
    const row = record(item, ['operationId', 'activatedAt']);
    return Object.freeze({ operationId: operation(row.operationId), activatedAt: timestamp(row.activatedAt) });
  });
  if (new Set(rows.map((row) => row.operationId)).size !== rows.length) invalid();
  return Object.freeze(rows);
}
/** Strict parse: unknown fields, duplicates and malformed values are refused, never repaired. */
export function parseUpgradeControl(text: string): UpgradeControl {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid();
  }
  const row = record(value, ['version', 'drain', 'activations']);
  if (row.version !== UPGRADE_CONTROL_VERSION) invalid();
  return Object.freeze({ version: 1, drain: drainOf(row.drain), activations: activationsOf(row.activations) });
}
/** A missing file is the empty control: no drain and nothing activated in the app. */
export async function readUpgradeControl(directory: string): Promise<UpgradeControl> {
  let bytes: Buffer;
  try {
    bytes = await readFile(join(directory, UPGRADE_CONTROL_FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyUpgradeControl;
    throw error;
  }
  if (bytes.length > MAXIMUM_BYTES) invalid();
  return parseUpgradeControl(bytes.toString('utf8'));
}
/** Durable atomic replace: a private temporary file, fsync, rename, then fsync of the directory. */
export async function writeUpgradeControl(directory: string, value: UpgradeControl): Promise<void> {
  const text = JSON.stringify(parseUpgradeControl(JSON.stringify(value)));
  if (Buffer.byteLength(text) > MAXIMUM_BYTES) invalid();
  const temporary = join(directory, `.${UPGRADE_CONTROL_FILE}.${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } catch (error) {
    await file.close();
    await rm(temporary, { force: true });
    throw error;
  }
  await file.close();
  await rename(temporary, join(directory, UPGRADE_CONTROL_FILE));
  const parent = await open(directory, 'r');
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}
