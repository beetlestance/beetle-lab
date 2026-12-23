const owners = ['tools/install/', 'tools/recovery/', 'tools/qualification/']; // qualification drives real providers by hand
const entrypoints = new Set([
  'agent/src/bootstrap/index.js',
  'agent/src/installation-state/index.js',
  'agent/src/journal/index.js',
  'agent/src/catalog/index.js',
  'agent/src/admission/index.js',
  'agent/src/link/index.js', // Decision 078: remote agent setup enrols over the link the agent uses.
  'agent/src/backends/docker/index.js',
  'agent/src/engine-provider/index.js', // Decision 061: the installed provider setting is validated as the agent does.
  'agent/src/engine-provider/runtime-id.js', // Decision 061: qualification tools derive the engine id as providers do.
  'agent/src/backends/ecs/index.js', // Decision 061: the moto check drives the real ecs provider.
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
/** Privileged offline composition only; runtime services cannot import installers. */
export function installationBoundary(file: string, resolved: string): boolean | undefined {
  if (owners.some((owner) => resolved.startsWith(owner)) && /^(?:app|agent|web|engines)\//.test(file)) return false;
  if (!owners.some((owner) => file.startsWith(owner)) || !/^(?:app|agent|web|engines)\//.test(resolved))
    return undefined;
  return entrypoints.has(resolved);
}
