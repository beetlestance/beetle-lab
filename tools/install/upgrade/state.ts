import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { installationStatePath } from '../../../agent/src/bootstrap/index.js';
import { INSTALLATION_STATE_SCHEMA_VERSION } from '../../../agent/src/installation-state/index.js';
import { OUTPUT_LEASE_SCHEMA_VERSION } from '../../../app/src/adapters/outbound/files/outputs/index.js';
import { RECOVERY_CONTROL_SCHEMA_VERSION } from '../../../app/src/bootstrap/recovery-control/index.js';
import { UPGRADE_CONTROL_FILE, UPGRADE_CONTROL_VERSION } from '../../../app/src/bootstrap/upgrade-control.js';
import {
  UPGRADE_HOST_RECORD_FILE,
  UPGRADE_HOST_RECORD_VERSION,
} from '../../../app/src/bootstrap/upgrade-host-record.js';
import { INSTALLATION_RECEIPT_BYTES } from '@beetle/contracts/installation-generation';
import { ProvisionError } from '../types.js';
import { paths } from '../src/configuration.js';
import { jsonBytes, parse, SELECTOR_VERSION } from '../src/receipt.js';
import { readPrivate, writePrivate } from './files.js';

/**
 * Who reads a persisted format first after the new release is in place, which decides how
 * it may change (decision 043, Rule 1):
 * - `services`: only the services the upgrade starts. A change is a numbered step here,
 *   which `setup upgrade` runs after the fence, inside the backup.
 * - `installer`: this installer, before its `state` step (the selector, receipts and
 *   config, read to evaluate the installation). A step needs the installer's reader to
 *   decode every version from the floor first, so none may exist until it does. The
 *   selector's reader (`captureReceipt`) decodes versions 1 and 2, so it has a step.
 * - `lease`: opened to take a startup lease before the backup. A step needs the lease to
 *   open every version from the floor first.
 * - `rewritten`: written whole in the current format by every setup or upgrade step.
 * Files outside the root (`bootstrap.sqlite`, origin and move records) are not restored by
 * a rollback, so they never migrate: every release from the floor up must keep reading them.
 * The upgrade receipt leaves `receipt.json` as a rollback ends (`rollback.ts`), so the
 * restored release reads none.
 */
export type StateStage = 'services' | 'installer' | 'lease' | 'rewritten';
/** One forward step of one format, from `from` to `from + 1`; never edited once released (Rule 2). */
export interface StateStep {
  readonly from: number;
  /** Rewrites the artifact at `path`, which holds version `from`, to version `from + 1`. */
  apply(path: string): Promise<void>;
}
export interface StateFormat {
  readonly id: string;
  /** The artifact's path in the installation root. */
  readonly path: (root: string) => string;
  /** `json`: the top-level `version` field; `sqlite`: `PRAGMA user_version`. */
  readonly kind: 'json' | 'sqlite';
  readonly stage: StateStage;
  /** The version the floor release wrote. Raise it with the floor, pruning the steps below. */
  readonly floor: number;
  /** The version this release reads: the owning module's constant. */
  readonly current: number;
  readonly steps: readonly StateStep[];
}
const json = (value: string) => (root: string) => join(root, value);
function recovery(condition: unknown): asserts condition {
  if (!condition) throw new ProvisionError('recovery_required');
}
/**
 * Selector 1 → 2 (decision 044): version 2 may record an external store binding (`stores`).
 * Every installation before it keeps its stores locally, so only the version changes. The
 * selector is replaced atomically, private, in the canonical form setup writes.
 */
const selectorStoreBinding: StateStep = {
  from: 1,
  async apply(path) {
    const bytes = await readPrivate(path, INSTALLATION_RECEIPT_BYTES);
    recovery(bytes !== undefined);
    const value = parse(bytes);
    recovery(value !== null && typeof value === 'object' && !Array.isArray(value));
    const selector = value as Record<string, unknown>;
    recovery(selector.version === 1 && !Object.hasOwn(selector, 'stores'));
    await writePrivate(path, jsonBytes({ ...selector, version: 2 }));
  },
};
/**
 * Selector 2 → 3 (Resources plan R4): version 3 may record a sensor policy (`sensors`). No
 * earlier installation has one, so only the version changes; a store binding is kept.
 */
const selectorSensorPolicy: StateStep = {
  from: 2,
  async apply(path) {
    const bytes = await readPrivate(path, INSTALLATION_RECEIPT_BYTES);
    recovery(bytes !== undefined);
    const value = parse(bytes);
    recovery(value !== null && typeof value === 'object' && !Array.isArray(value));
    const selector = value as Record<string, unknown>;
    recovery(selector.version === 2 && !Object.hasOwn(selector, 'sensors'));
    await writePrivate(path, jsonBytes({ ...selector, version: 3 }));
  },
};
const backend = (name: string) => (root: string) => join(paths(root).backendData, name);
/** Every persisted format outside the two databases that accepts only its current version. */
export const stateFormats: readonly StateFormat[] = Object.freeze([
  {
    id: 'selector',
    path: json('config/configuration-state.json'),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: SELECTOR_VERSION,
    steps: [selectorStoreBinding, selectorSensorPolicy],
  },
  {
    id: 'baseline-receipt',
    path: json('installation.json'),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: 1,
    steps: [],
  },
  {
    id: 'installation-config',
    path: json('config/installation.json'),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: 1,
    steps: [],
  },
  {
    id: 'agent-config',
    path: json('config/agent.json'),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: 1,
    steps: [],
  },
  {
    id: 'backend-agent-config',
    path: json('config/backend-agent.json'),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: 1,
    steps: [],
  },
  {
    id: 'upgrade-control',
    path: backend(UPGRADE_CONTROL_FILE),
    kind: 'json',
    stage: 'installer',
    floor: 1,
    current: UPGRADE_CONTROL_VERSION,
    steps: [],
  },
  {
    id: 'recovery-control',
    path: backend('recovery-control.sqlite'),
    kind: 'sqlite',
    stage: 'lease',
    floor: 1,
    current: RECOVERY_CONTROL_SCHEMA_VERSION,
    steps: [],
  },
  {
    id: 'installation-state',
    path: (root: string) => installationStatePath(join(paths(root).agentJournal, 'journal.sqlite')),
    kind: 'sqlite',
    stage: 'lease',
    floor: 1,
    current: INSTALLATION_STATE_SCHEMA_VERSION,
    steps: [],
  },
  {
    id: 'output-lease',
    path: backend('outputs/namespace.sqlite'),
    kind: 'sqlite',
    stage: 'services',
    floor: 1,
    current: OUTPUT_LEASE_SCHEMA_VERSION,
    steps: [],
  },
  {
    id: 'upgrade-host-record',
    path: backend(UPGRADE_HOST_RECORD_FILE),
    kind: 'json',
    stage: 'rewritten',
    floor: 1,
    current: UPGRADE_HOST_RECORD_VERSION,
    steps: [],
  },
  {
    id: 'move-fact',
    path: backend('move.json'),
    kind: 'json',
    stage: 'rewritten',
    floor: 1,
    // Projected by setup on every run from the move record (`move/index.ts`).
    current: 1,
    steps: [],
  },
] satisfies StateFormat[]);

/** The artifact's version, or undefined when it is absent or held by a serving owner. */
export async function stateVersion(format: StateFormat, root: string): Promise<number | undefined> {
  const path = format.path(root);
  if (format.kind === 'json') {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return Number.NaN;
    }
    const version = (value as { version?: unknown } | null)?.version;
    return Number.isSafeInteger(version) ? (version as number) : Number.NaN;
  }
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 100 });
  } catch {
    return undefined;
  }
  try {
    return Number(db.prepare('PRAGMA user_version').get()?.user_version);
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}
/**
 * `state_schema` when a format is outside the floor's version to this release's (unparsable
 * counts as outside). Recovery control is named by `recovery_control_schema` instead.
 */
export async function stateBlockers(root: string, formats = stateFormats): Promise<string[]> {
  for (const format of formats) {
    if (format.id === 'recovery-control') continue;
    const version = await stateVersion(format, root);
    if (version === undefined) continue;
    if (!(version >= format.floor && version <= format.current)) return ['state_schema'];
  }
  return [];
}
/**
 * Runs every pending step, in order per format; returns whether any ran. Each step checks the
 * artifact's own version first, so a rerun after a crash resumes where it stopped.
 */
export async function migrateState(root: string, formats = stateFormats): Promise<boolean> {
  let ran = false;
  for (const format of formats) {
    for (;;) {
      const version = await stateVersion(format, root);
      if (version === undefined || version === format.current) break;
      const step = format.steps.find((candidate) => candidate.from === version);
      if (!step) throw new ProvisionError('recovery_required');
      await step.apply(format.path(root));
      if ((await stateVersion(format, root)) !== version + 1) throw new ProvisionError('recovery_required');
      ran = true;
    }
  }
  return ran;
}
