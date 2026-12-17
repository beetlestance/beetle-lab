/** The external-postgres profile's cases and public identity; the verdict is the external stores' one. */
import type { StoreProfile } from '../external-stores/values.js';
import { POSTGRES_IMAGE } from './database.js';

/** Every case the profile must pass, in the order it runs them. */
export const externalPostgresCases = [
  'fresh-install',
  'database-outage',
  'move-to-local',
  'move-to-postgres',
  'bound-upgrade-rollback',
  'bound-upgrade',
] as const;
export type PostgresCase = (typeof externalPostgresCases)[number];
export const externalPostgres: StoreProfile<PostgresCase> = {
  profile: 'external-postgres',
  // A closed token: the pinned image's digest prefix, never a host or credential.
  server: `postgres-${POSTGRES_IMAGE.slice(POSTGRES_IMAGE.indexOf(':') + 1, POSTGRES_IMAGE.indexOf(':') + 13)}`,
  cases: externalPostgresCases,
};
