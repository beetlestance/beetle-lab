import { randomUUID } from 'node:crypto';
import type { ApiClient } from '@beetle/contracts/api';
import { value } from '../public-api.js';
import { configuration } from '../../resources/lifecycle/configuration.js';
/** Decision 036 never runs two charged runs against one host and port, so each suite has its own alias. */
export const targetHosts = { shared: 'target', pervu: 'target-pervu', arrival: 'target-arrival' } as const;
export async function author(
  api: ApiClient,
  key: 'shared' | 'pervu' | 'arrival',
  cap: { cpuMillis: number; memoryBytes: number },
) {
  const organization = value(
    await api.createOrganization({
      body: { scope: { kind: 'installation' }, requestId: randomUUID(), name: key, slug: key },
    }),
  );
  const workspace = value(
    await api.createWorkspace({
      params: { organizationId: organization.id },
      body: { scope: { kind: 'organization', organizationId: organization.id }, requestId: randomUUID(), name: key },
    }),
  );
  // Decision 036: a first parallel run gets its organisation's whole cap; half the share lets two fit.
  const settings = value(await api.getOrganizationSettings({ params: { organizationId: organization.id } }));
  value(
    await api.patchOrganizationSettings({
      params: { organizationId: organization.id },
      body: {
        scope: { kind: 'organization', organizationId: organization.id },
        schemaVersion: 2,
        requestId: randomUUID(),
        expectedVersion: settings.version,
        patch: { capacity: cap },
      },
    }),
  );
  const params = { organizationId: organization.id, workspaceId: workspace.id };
  const scope = { kind: 'workspace' as const, ...params };
  const suite = value(await api.createSuite({ params, body: { scope, requestId: randomUUID(), name: key } }));
  const config = await configuration();
  config.target = `http://${targetHosts[key]}:8080`;
  config.requests = [
    {
      id: 'get',
      name: key,
      method: 'GET',
      path: '/' + key,
      query: {},
      headers: {},
      assertions: [{ id: 'ok', kind: 'statusEq', value: 200, required: true }],
    },
  ];
  const revision = value(
    await api.createSuiteRevision({
      params: { ...params, suiteId: suite.id },
      body: {
        scope,
        requestId: randomUUID(),
        expectedVersion: suite.version,
        engineId: 'k6',
        configVersion: 1,
        config,
      },
    }),
  );
  return { params, scope, revision };
}
