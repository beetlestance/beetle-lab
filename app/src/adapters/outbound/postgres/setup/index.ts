/** Installer entry point for the Postgres metadata store (plan P6): setup's connection and the database it creates. */
export { openSetupConnection, inTransaction, SETUP_APPLICATION_NAME } from './session.js';
export {
  checkTargetServer,
  createMetadataSchema,
  inspectTarget,
  installMetadataSchema,
  PostgresSetupError,
} from './target.js';
export type { PostgresSetupReason, TargetState } from './target.js';
export { measureRoundTrips, ROUND_TRIP_SAMPLES, SUPPORTED_ROUND_TRIP_MS } from './round-trips.js';
export type { RoundTrips } from './round-trips.js';
export { readMarker, MARKER_TABLE } from '../marker.js';
export type { PostgresConnection } from '../connection.js';
export type { PostgresMetadataLocation } from '../worker.js';
export { POSTGRES_BASELINE_SCHEMA_VERSION } from '../baseline/index.js';
export { PostgresMigrationError } from '../migrations.js';
