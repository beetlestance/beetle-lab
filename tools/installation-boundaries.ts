const owners = ['tools/install/', 'tools/recovery/'];
const entrypoints = new Set([
  'agent/src/bootstrap/index.js',
  'agent/src/installation-state/index.js',
  'agent/src/journal/index.js',
  'agent/src/catalog/index.js',
  'agent/src/admission/index.js',
  'agent/src/backends/docker/index.js',
  'app/src/domain/settings/index.js', // Pure settings validation for offline capacity planning.
  'app/src/domain/storage-probe/index.js', // Decision 059: the storage report shared with the backend storage check.
  'app/src/domain/upgrade-checks/index.js', // Decision 071: the free-space margin shared with the backend's pre-check.
  'app/src/bootstrap/api.js',
  'app/src/bootstrap/historical.js',
  'app/src/bootstrap/configuration.js',
  'app/src/adapters/outbound/sqlite/index.js',
  'app/src/adapters/outbound/sqlite/cold-inspection/index.js',
  'agent/src/journal/cold-inspection/index.js',
  'app/src/adapters/outbound/files/outputs/index.js',
  'app/src/adapters/outbound/files/inputs/index.js',
  'app/src/bootstrap/recovery-control/index.js',
  'app/src/bootstrap/upgrade-control.js', // Cold read of the app activation record.
  'app/src/bootstrap/upgrade-host-record.js', // The host's record the backend reports.
  'app/src/bootstrap/store-binding.js', // Decision 044: setup checks its environment against the store binding.
  'app/src/adapters/outbound/object-store/index.js', // Decision 044: fresh setup writes the store's marker object.
  'app/src/bootstrap/metadata-store.js', // Plan P6: setup reads BEETLE_DATABASE_* and the secret files as the backend does.
  'app/src/adapters/outbound/postgres/setup/index.js', // Plan P6: setup creates the Postgres metadata schema.
  'app/src/adapters/outbound/metadata-move/index.js', // Plan P6: `setup store move metadata` copies and verifies.
  'app/src/bootstrap/oidc-configuration.js', // Decision 058: the upgrade candidate's OIDC secret is read as the backend does.
]);
/** Test fixtures the installer's tests share with the backend's (fake S3; plan P6's synthetic metadata). */
const installTestFixtures = new Set(['app/test/object-store/fake-s3.js', 'app/test/storage/metadata-move-fixture.js']);
/** Privileged offline composition only; runtime services cannot import installers. */
export function installationBoundary(file: string, resolved: string): boolean | undefined {
  if (file.startsWith('tools/recovery/test/') && resolved === 'app/test/storage/fixture.js') return true;
  if (file.startsWith('tools/install/test/') && installTestFixtures.has(resolved)) return true;
  if (owners.some((owner) => resolved.startsWith(owner)) && /^(?:app|agent|web|engines)\//.test(file)) return false;
  if (!owners.some((owner) => file.startsWith(owner)) || !/^(?:app|agent|web|engines)\//.test(resolved))
    return undefined;
  return entrypoints.has(resolved);
}
