import type { PostgresConnection } from '../postgres/connection.js';
import { readMarker } from '../postgres/marker.js';
import { runPostgresMigrations } from '../postgres/migrations.js';
import type { PostgresMigration } from '../postgres/migrations.js';
import { POSTGRES_BASELINE_SCHEMA_VERSION } from '../postgres/baseline/index.js';
import { inTransaction } from '../postgres/setup/session.js';
import { PostgresSetupError } from '../postgres/setup/target.js';
import { MetadataMoveError } from './sides.js';
import { currentSchema, schemaVersion } from './schema-copy.js';

/**
 * Decision 067: the upgrade of a PostgreSQL binding whose user may not `CREATE` a schema. The
 * session opens on the bound schema; one transaction checks this installation's marker, runs the
 * migration chain (`postgres/migrations.ts`) on the schema itself and checks that it ends at this
 * release's number, then commits. A failure anywhere rolls it all back, so the schema stays exactly
 * as it was. A schema already at this release's number (a rerun after the commit) runs no step.
 * There is no copy to go back to afterwards: going back is the operator's own database backup.
 */
export interface InPlaceSummary {
  readonly schema: string;
  readonly from: number;
  readonly to: number;
  readonly steps: number;
}
/** Test seam: another chain and target in place of this release's. */
export interface InPlaceSeam {
  readonly chain?: readonly PostgresMigration[];
  readonly target?: number;
}

export function migrateSchemaInPlace(
  db: PostgresConnection,
  installationId: string,
  seam?: InPlaceSeam,
): InPlaceSummary {
  const target = seam?.target ?? POSTGRES_BASELINE_SCHEMA_VERSION;
  return inTransaction(db, () => {
    const schema = currentSchema(db);
    if (readMarker((sql) => db.queryNative(sql))?.installationId !== installationId)
      throw new PostgresSetupError('other_installation');
    const from = schemaVersion(db);
    if (from === null) throw new MetadataMoveError('shape');
    const steps = runPostgresMigrations(db, from, target, seam?.chain);
    if (schemaVersion(db) !== target) throw new MetadataMoveError('shape');
    return Object.freeze({ schema, from, to: target, steps });
  });
}
