import { performance } from 'node:perf_hooks';
import { MetadataMoveError } from '../../../app/src/adapters/outbound/metadata-move/index.js';
import {
  installMetadataSchema,
  measureRoundTrips,
  openSetupConnection,
  PostgresMigrationError,
  PostgresSetupError,
} from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import type { PostgresConnection, RoundTrips } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import { MetadataStoreError, metadataStoreBinding } from '../../../app/src/bootstrap/metadata-store.js';
import type { MetadataStoreBinding, MetadataStoreSettings } from '../../../app/src/bootstrap/metadata-store.js';
import { ProvisionError } from '../types.js';
import type { MetadataSetup, MetadataStoreReport, ProvisionContext } from '../types.js';

/**
 * Plan P6: setup's side of a PostgreSQL metadata store. A fresh setup binds it before anything
 * local exists: it connects with the backend's settings (TLS, CA and password files) and the
 * installation's advisory lock, measures the round trip (decision 044's 1 ms condition, a warning),
 * and creates the baseline and the marker row in one transaction. Failures keep fixed codes: a
 * database that does not answer is `io`; one that is not empty or names another installation is
 * `conflict`; a server below 19 or without `CREATE` is `invalid_input`, each with a fixed hint.
 */
const statusOf = (error: unknown): string | undefined =>
  error instanceof Error ? (Object.getOwnPropertyDescriptor(error, 'code')?.value as string | undefined) : undefined;

export function metadataProvisionError(error: unknown): ProvisionError {
  if (error instanceof ProvisionError) return error;
  if (error instanceof PostgresSetupError) {
    const code = error.reason === 'not_empty' || error.reason === 'other_installation' ? 'conflict' : 'invalid_input';
    return new ProvisionError(code, { cause: error });
  }
  if (error instanceof MetadataMoveError || error instanceof PostgresMigrationError)
    return new ProvisionError('recovery_required', { cause: error });
  if (error instanceof MetadataStoreError) return new ProvisionError('invalid_input', { cause: error });
  // The adapter's codes: another session holds this installation's lock (a running backend).
  if (statusOf(error) === 'owned') return new ProvisionError('conflict', { cause: error });
  return new ProvisionError('io', { cause: error });
}

/**
 * Setup's session for `installationId`, within the operation's deadline; errors as above.
 * `schema` (plan P7) is the binding's upgrade schema, when it records one.
 */
export async function connectMetadata(
  metadata: MetadataSetup,
  installationId: string,
  context: Pick<ProvisionContext, 'deadline'>,
  schema?: string,
): Promise<PostgresConnection> {
  try {
    const location = await metadata.location(installationId);
    const remaining = Math.floor(context.deadline - performance.now());
    if (remaining < 1000) throw new ProvisionError('deadline');
    return openSetupConnection(location, remaining, schema);
  } catch (error) {
    throw metadataProvisionError(error);
  }
}

export function metadataReport(settings: MetadataStoreSettings, roundTrips: RoundTrips): MetadataStoreReport {
  const { medianMs, maxMs, samples, limitMs } = roundTrips;
  return Object.freeze({
    kind: 'postgres',
    roundTrip: Object.freeze({ medianMs, maxMs, samples, limitMs }),
    slow: roundTrips.exceeded,
    tlsOptOut: settings.sslMode !== 'verify-full',
  });
}

export interface BoundMetadata {
  readonly binding: MetadataStoreBinding;
  readonly report: MetadataStoreReport;
}

/** Fresh setup: the database becomes this installation's, or nothing is written. */
export async function bindMetadataStore(
  metadata: MetadataSetup,
  installationId: string,
  context: Pick<ProvisionContext, 'deadline'>,
): Promise<BoundMetadata> {
  let binding: MetadataStoreBinding;
  try {
    binding = metadataStoreBinding(metadata.settings, installationId);
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
  const db = await connectMetadata(metadata, installationId, context);
  try {
    const roundTrips = measureRoundTrips(db);
    installMetadataSchema(db, installationId);
    return { binding, report: metadataReport(metadata.settings, roundTrips) };
  } catch (error) {
    throw metadataProvisionError(error);
  } finally {
    await db.closed().catch(() => undefined);
  }
}
