import { PostgresConnection } from '../connection.js';
import type { PostgresMetadataLocation } from '../worker.js';

/**
 * Setup's own connection to the metadata database (plan P6): the bound store's settings (TLS, CA
 * and password files as the backend reads them, `metadata-store.ts`) and the installation's
 * advisory lock, so a backend cannot start beside it. Longer statements than the backend's 25 s,
 * since the baseline script and a store move's copy run as single statements or transactions,
 * and a larger helper heap for the copy's pages.
 */
export const SETUP_APPLICATION_NAME = 'beetle-lab-setup';
export const SETUP_STATEMENT_TIMEOUT_MS = 120_000;
const SETUP_HELPER_HEAP_MB = 256;

/**
 * `withinMs` caps each statement below the caller's own deadline (a fresh setup has 30 s).
 * `schema` (plan P7) opens the session on an upgrade's schema instead of the role's default.
 */
export function openSetupConnection(
  location: PostgresMetadataLocation,
  withinMs?: number,
  schema?: string,
): PostgresConnection {
  const statementTimeoutMs = Math.max(
    1000,
    Math.min(SETUP_STATEMENT_TIMEOUT_MS, withinMs ?? SETUP_STATEMENT_TIMEOUT_MS),
  );
  return new PostgresConnection({
    helperUrl: new URL(location.helperUrl),
    heapMb: SETUP_HELPER_HEAP_MB,
    settings: {
      ...location.settings,
      ...(schema === undefined ? {} : { schema }),
      applicationName: SETUP_APPLICATION_NAME,
      statementTimeoutMs,
      idleInTransactionTimeoutMs: statementTimeoutMs * 4,
    },
  });
}

/** Runs `work` in one transaction; any failure rolls it back and is rethrown. */
export function inTransaction<T>(db: PostgresConnection, work: () => T): T {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* The session is gone; the server rolls the transaction back with it. */
      }
    }
    throw error;
  }
}
