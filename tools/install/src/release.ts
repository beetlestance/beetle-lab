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
 * The release this installer ships in and the one release it upgrades from (root
 * `package.json`: `version`, `beetle.upgradesFrom` and the predecessor's schema versions
 * `beetle.upgradesFromSchemas`). An installation records the release that installed or
 * last upgraded it in its selector.
 */
export const releaseIdentity = Object.freeze({
  release: required(version),
  upgradesFrom: required(beetle.upgradesFrom),
  schemas: schemas({
    metadata: METADATA_SCHEMA_VERSION,
    journal: JOURNAL_SCHEMA_VERSION,
    recoveryControl: RECOVERY_CONTROL_SCHEMA_VERSION,
  }),
  predecessorSchemas: schemas(beetle.upgradesFromSchemas),
});
export type ReleaseIdentity = typeof releaseIdentity;

/**
 * `setup upgrade` accepts an installation of this release (images rebuilt within it) or of
 * the one predecessor. An installation from before releases were recorded (2.0.2 and older)
 * has no name; its schemas decide, as the cold inspection already checks them.
 */
export function releaseBlockers(installed: string | undefined, identity: ReleaseIdentity = releaseIdentity): string[] {
  if (installed === undefined || installed === identity.release || installed === identity.upgradesFrom) return [];
  return ['release_not_supported'];
}
const schemaBlocker: Readonly<Record<keyof SchemaVersions, string>> = {
  metadata: 'metadata_schema',
  journal: 'journal_schema',
  recoveryControl: 'recovery_control_schema',
};
/**
 * The stores of a named release must carry exactly that release's schemas: this one's when
 * images were rebuilt within it, the declared predecessor's otherwise. An unnamed (2.0.2 and
 * older) installation keeps the cold inspection's metadata and Journal ranges, and its
 * recovery control must be one of the two. An unsupported release is named by
 * `releaseBlockers` instead.
 */
export function schemaBlockers(
  installed: string | undefined,
  observed: { readonly [K in keyof SchemaVersions]?: number | undefined },
  identity: ReleaseIdentity = releaseIdentity,
): string[] {
  const accepted = (key: keyof SchemaVersions): readonly number[] | null => {
    if (installed === identity.release) return [identity.schemas[key]];
    if (installed === identity.upgradesFrom) return [identity.predecessorSchemas[key]];
    if (installed !== undefined) return null;
    return key === 'recoveryControl' ? [identity.predecessorSchemas[key], identity.schemas[key]] : null;
  };
  return schemaKeys
    .filter((key) => {
      const value = observed[key];
      const expected = accepted(key);
      return value !== undefined && expected !== null && !expected.includes(value);
    })
    .map((key) => schemaBlocker[key]);
}
