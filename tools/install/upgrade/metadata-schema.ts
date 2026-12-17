import {
  canCreateSchema,
  copyMetadataSchema,
  hasSchemaCopy,
} from '../../../app/src/adapters/outbound/metadata-move/index.js';
import type { SchemaCopySeam } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import {
  POSTGRES_BASELINE_SCHEMA_VERSION,
  readMarker,
} from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import { compareMetadataBinding, upgradeSchemaName } from '../../../app/src/bootstrap/metadata-store.js';
import type { MetadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import { BindingChangedError, ProvisionError, UpgradeBlockedError } from '../types.js';
import type { MetadataSetup } from '../types.js';
import type { Captured } from '../src/capture.js';
import { connectMetadata, metadataProvisionError } from '../src/metadata-store.js';
import type { Receipt } from '../src/receipt.js';
import { publishStores } from '../store-move/selector.js';
import type { ColdMetadataReader } from './quiescence.js';

/**
 * Plan P7: the upgrade of an installation whose metadata is in PostgreSQL (decision 044). Before
 * the leases, the bound database must answer, hold this installation's marker in the bound schema
 * and let setup create a schema (`upgrade_blocked store_unreachable` / `store_privileges`,
 * `binding_changed metadata_store`). The metadata step copies the bound schema into
 * `beetle_<operation>` server-side, verifies and migrates the copy in one transaction
 * (`metadata-move/schema-copy.ts`), then switches the selector's binding to it with one rename,
 * keeping the fence. Rollback restores the sealed selector, whose binding names the untouched
 * source; activation keeps the source until the next upgrade's copy drops it.
 */
export interface MetadataStepSeam {
  readonly copy?: SchemaCopySeam;
  /** Throws after the named step (`copied`), standing in for a crash. */
  readonly step?: (name: string) => void;
}
const changed = (cause?: unknown) => new BindingChangedError(['metadata_store'], { cause });
const blocked = (item: string, cause?: unknown) => Object.assign(new UpgradeBlockedError([item]), { cause });

/** The recorded binding the environment must name; refuses as every installed command does. */
function boundStore(c: Captured, receipt: Receipt): { binding: MetadataStoreBinding; metadata: MetadataSetup } {
  const binding = receipt.stores?.metadata;
  const metadata = c.context.metadata;
  if (!binding) throw new ProvisionError('recovery_required');
  try {
    if (!metadata || !compareMetadataBinding(metadata.settings, binding)) throw changed();
  } catch (cause) {
    throw cause instanceof BindingChangedError ? cause : changed(cause);
  }
  return { binding, metadata };
}

/** Setup's session on the bound schema; a database that does not answer is `store_unreachable`. */
export async function openBoundMetadata(c: Captured, receipt: Receipt): Promise<PostgresConnection> {
  const { binding, metadata } = boundStore(c, receipt);
  try {
    return await connectMetadata(metadata, receipt.installationId, c.context, binding.schema);
  } catch (error) {
    if (error instanceof ProvisionError && error.code === 'io') throw blocked('store_unreachable', error);
    throw error;
  }
}

async function closing<T>(db: PostgresConnection, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    await db.closed().catch(() => undefined);
  }
}

/** Before the leases and the fence: reachable, this installation's marker, and `CREATE` on the database. */
export async function preflightMetadataStore(c: Captured, receipt: Receipt): Promise<void> {
  if (!receipt.stores?.metadata) return;
  const db = await openBoundMetadata(c, receipt);
  await closing(db, () => {
    let marker;
    let allowed;
    try {
      marker = readMarker((sql) => db.queryNative(sql));
      allowed = canCreateSchema(db);
    } catch (error) {
      throw blocked('store_unreachable', error);
    }
    if (marker?.installationId !== receipt.installationId) throw changed();
    if (!allowed) throw blocked('store_privileges');
  });
}

/** Cold reads of the bound Postgres metadata through setup's session, read-only while they run. */
export function postgresReader(db: PostgresConnection): ColdMetadataReader {
  return (read) => {
    db.execNative('SET default_transaction_read_only = on');
    try {
      return read(db);
    } finally {
      db.execNative('RESET default_transaction_read_only');
    }
  };
}

/** `work` with the cold metadata reader of the receipt's binding: undefined (SQLite) or the session's. */
export async function withColdMetadata<T>(
  c: Captured,
  receipt: Receipt,
  work: (reader: ColdMetadataReader | undefined) => Promise<T>,
): Promise<T> {
  if (!receipt.stores?.metadata) return work(undefined);
  const db = await openBoundMetadata(c, receipt);
  return closing(db, () => work(postgresReader(db)));
}

function schemaNumber(db: PostgresConnection): number {
  return Number(db.queryNative('SELECT schema_version FROM beetle_meta WHERE id=1')[0]?.schema_version);
}

/**
 * The metadata step on PostgreSQL. Already switched (a resume): the bound copy must be this
 * release's schema. Otherwise copy, verify and migrate, then the selector rename. A copy that does
 * not verify is `recovery_required` with nothing switched; `setup upgrade rollback` restores.
 */
export async function migratePostgresMetadata(
  fresh: () => Captured,
  selector: Receipt,
  operationId: string,
  seam?: MetadataStepSeam,
): Promise<number> {
  const c = fresh();
  const { binding } = boundStore(c, selector);
  const target = upgradeSchemaName(operationId);
  const ids = { installationId: selector.installationId, operationId };
  const db = await openBoundMetadata(c, selector);
  await closing(db, () => {
    try {
      if (binding.schema === target) {
        if (!hasSchemaCopy(db, target, ids)) throw new ProvisionError('recovery_required');
      } else copyMetadataSchema(db, { ...ids, target }, seam?.copy);
    } catch (error) {
      throw metadataProvisionError(error);
    }
  });
  seam?.step?.('copied');
  if (binding.schema !== target)
    await publishStores(fresh(), selector, 'metadata', { ...binding, schema: target }, operationId);
  const bound = { ...selector, stores: { ...selector.stores, metadata: { ...binding, schema: target } } };
  const copy = await openBoundMetadata(fresh(), bound);
  const version = await closing(copy, () => schemaNumber(copy));
  if (version !== POSTGRES_BASELINE_SCHEMA_VERSION) throw new ProvisionError('recovery_required');
  return version;
}
