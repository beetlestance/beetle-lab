// The bundler inlines these fields at build time, so the installer knows the release it ships in.
import { beetle, version } from '../../../package.json';
import { JOURNAL_SCHEMA_VERSION } from '../../../agent/src/journal/cold-inspection/index.js';
import { METADATA_SCHEMA_VERSION } from '../../../app/src/adapters/outbound/sqlite/cold-inspection/index.js';
import { RECOVERY_CONTROL_SCHEMA_VERSION } from '../../../app/src/bootstrap/recovery-control/index.js';

const releaseName = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/u;
/** Whether a value can be a recorded release name. */
export const validRelease = (value: unknown): value is string => typeof value === 'string' && releaseName.test(value);
function required(value: unknown): string {
  if (!validRelease(value)) throw new TypeError('Invalid release identity');
  return value;
}
/** The `PRAGMA user_version` of each store the upgrade carries across. */
export interface SchemaVersions {
  readonly metadata: number;
  readonly journal: number;
  readonly recoveryControl: number;
}
const schemaKeys = ['metadata', 'journal', 'recoveryControl'] as const;
function schemas(value: unknown): SchemaVersions {
  const row = value as Record<string, unknown> | null;
  if (row === null || typeof row !== 'object' || Object.keys(row).sort().join() !== [...schemaKeys].sort().join())
    throw new TypeError('Invalid predecessor schemas');
  for (const key of schemaKeys)
    if (!Number.isSafeInteger(row[key]) || (row[key] as number) < 1) throw new TypeError('Invalid predecessor schemas');
  return Object.freeze({
    metadata: row.metadata,
    journal: row.journal,
    recoveryControl: row.recoveryControl,
  } as SchemaVersions);
}
/**
 * The release this installer ships in and its floor: the oldest release it upgrades from
 * directly ([decision 043](../../../docs/decisions.md#043-upgrade-from-an-oldest-supported-release)). Root `package.json`:
 * `version`, `beetle.upgradesFrom` (the floor) and `beetle.upgradesFromSchemas` (the floor's
 * schema versions). The field names predate the floor; only this bundle reads them, as the
 * bundler inlines them, so they stay. An installation records the release that installed or
 * last upgraded it in its selector.
 */
export const releaseIdentity = Object.freeze({
  release: required(version),
  floor: required(beetle.upgradesFrom),
  schemas: schemas({
    metadata: METADATA_SCHEMA_VERSION,
    journal: JOURNAL_SCHEMA_VERSION,
    recoveryControl: RECOVERY_CONTROL_SCHEMA_VERSION,
  }),
  floorSchemas: schemas(beetle.upgradesFromSchemas),
});
export type ReleaseIdentity = typeof releaseIdentity;
if (compareReleases(releaseIdentity.floor, releaseIdentity.release) > 0) throw new TypeError('Invalid release floor');
for (const key of schemaKeys)
  if (releaseIdentity.floorSchemas[key] > releaseIdentity.schemas[key]) throw new TypeError('Invalid release floor');

/**
 * Semantic-version precedence of two valid release names: negative when `a` is older. A
 * prerelease sorts before its release; its identifiers compare numerically when both are
 * numeric, else as text, and a longer list wins a tie.
 */
export function compareReleases(a: string, b: string): number {
  const x = splitRelease(a);
  const y = splitRelease(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = x.core[index]! - y.core[index]!;
    if (difference !== 0) return Math.sign(difference);
  }
  if (x.pre === null || y.pre === null) return x.pre === y.pre ? 0 : x.pre === null ? 1 : -1;
  for (let index = 0; index < Math.min(x.pre.length, y.pre.length); index += 1) {
    const order = compareIdentifier(x.pre[index]!, y.pre[index]!);
    if (order !== 0) return order;
  }
  return Math.sign(x.pre.length - y.pre.length);
}
function splitRelease(value: string): { core: number[]; pre: string[] | null } {
  const [core = '', pre] = value.split(/-(.*)/su, 2);
  return { core: core.split('.').map(Number), pre: pre === undefined ? null : pre.split('.') };
}
function compareIdentifier(p: string, q: string): number {
  if (/^\d+$/u.test(p) && /^\d+$/u.test(q)) return Math.sign(Number(p) - Number(q));
  return p < q ? -1 : p > q ? 1 : 0;
}

/**
 * `setup upgrade` accepts an installation of any release from the floor up to this one (images
 * rebuilt within it included) and runs the whole forward chain from there. An older or newer
 * release is `release_not_supported`. An installation from before releases were recorded
 * (2.0.2 and older) has no name; its schemas decide, as the cold inspection already checks them.
 */
export function releaseBlockers(installed: string | undefined, identity: ReleaseIdentity = releaseIdentity): string[] {
  if (installed === undefined) return [];
  const supported =
    compareReleases(installed, identity.floor) >= 0 && compareReleases(installed, identity.release) <= 0;
  return supported ? [] : ['release_not_supported'];
}
const schemaBlocker: Readonly<Record<keyof SchemaVersions, string>> = {
  metadata: 'metadata_schema',
  journal: 'journal_schema',
  recoveryControl: 'recovery_control_schema',
};
/**
 * The stores of a named release in range must carry schemas from the floor's up to this
 * release's: the chain migrates each forward from wherever it stands. An unnamed (2.0.2 and
 * older) installation keeps the cold inspection's metadata and Journal ranges, and its recovery
 * control must be in the same range. A release out of range is named by `releaseBlockers`.
 */
export function schemaBlockers(
  installed: string | undefined,
  observed: { readonly [K in keyof SchemaVersions]?: number | undefined },
  identity: ReleaseIdentity = releaseIdentity,
): string[] {
  if (installed !== undefined && releaseBlockers(installed, identity).length) return [];
  const checked = (key: keyof SchemaVersions) => installed !== undefined || key === 'recoveryControl';
  return schemaKeys
    .filter((key) => {
      const value = observed[key];
      if (value === undefined || !checked(key)) return false;
      return value < identity.floorSchemas[key] || value > identity.schemas[key];
    })
    .map((key) => schemaBlocker[key]);
}
