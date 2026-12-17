import { PostgresSetupError } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import type { PostgresSetupReason } from '../../../app/src/adapters/outbound/postgres/setup/index.js';
import {
  DATABASE_ENVIRONMENT,
  MetadataBindingError,
  metadataBindingHints,
  metadataLocation,
  metadataStoreSettings,
} from '../../../app/src/bootstrap/metadata-store.js';
import { ProvisionError } from '../types.js';
import type { MetadataSetup, MetadataStoreReport } from '../types.js';

/**
 * Plan P6: the PostgreSQL metadata store `compose.stores.yml` passes to setup (BEETLE_DATABASE_*),
 * redacted, with its secrets read only when a connection is made; null when none is set.
 * Malformed settings are `invalid_input` with the fixed hint.
 */
export function composeMetadata(
  environment: Readonly<Record<string, string | undefined>>,
  backendWorkerUrl: URL,
): MetadataSetup | null {
  let settings;
  try {
    settings = metadataStoreSettings(environment);
  } catch (cause) {
    throw new ProvisionError('invalid_input', { cause });
  }
  if (!settings) return null;
  const names = Object.values(DATABASE_ENVIRONMENT);
  const kept = Object.freeze(Object.fromEntries(names.map((name) => [name, environment[name]])));
  const helper = new URL('./postgres-helper.js', backendWorkerUrl);
  const chosen = settings;
  return Object.freeze({
    settings: chosen,
    location: (installationId: string) => metadataLocation(kept, chosen, installationId, helper),
  });
}

const setupHints: Readonly<Record<PostgresSetupReason, string>> = Object.freeze({
  server_version: 'The database server is older than PostgreSQL 19, the oldest one Beetle Lab supports.\n',
  privileges:
    'The database user may not create tables in the database: grant it CREATE on the schema it uses (public by default), then run setup again.\n',
  not_empty:
    'The database named by BEETLE_DATABASE_URL is not empty. Setup and `setup store move metadata --to external` need an empty database of their own; nothing was written to it.\n',
  other_installation:
    "The database named by BEETLE_DATABASE_URL already holds another installation's metadata. Use an empty database; nothing was written to it.\n",
});

/** The fixed hint of a metadata-store refusal; it never repeats a configured value. */
export function metadataHint(error: ProvisionError): string | undefined {
  const cause = error.cause;
  if (cause instanceof MetadataBindingError) return metadataBindingHints[cause.reason];
  if (cause instanceof PostgresSetupError) return setupHints[cause.reason];
  return undefined;
}

/** Decision 044's warnings: a round trip above the supported limit, and TLS that does not verify the name. */
export function reportMetadataStore(report: MetadataStoreReport | undefined): void {
  if (!report) return;
  if (report.slow) {
    const { medianMs, samples, limitMs } = report.roundTrip;
    process.stderr.write(
      `metadata_store_slow\nThe PostgreSQL round trip measured ${medianMs} ms (median of ${samples}); the supported limit is ${limitMs} ms. Beetle Lab still works, but slow statements can stall operations against the 5 s watchdog. Put the database nearer the backend, or keep the metadata in SQLite.\n`,
    );
  }
  if (report.tlsOptOut)
    process.stderr.write(
      'metadata_store_tls\nBEETLE_DATABASE_URL sets an sslmode that does not verify the server name. verify-full is the default; use it unless the network is private.\n',
    );
}
