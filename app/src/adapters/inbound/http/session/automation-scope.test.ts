import { expect, it } from 'vitest';
import {
  apiOperations,
  EXPORT_CONTENT_ROUTE,
  RUN_ARTIFACT_CONTENT_ROUTE,
  RUN_EVENT_STREAM_ROUTE,
} from '@beetle/contracts/api';
import { apiRoutePath } from '../api-route.js';
import { AUTOMATION_TOKEN_WRITES, automationRoute } from './automation-scope.js';

const admitted = (name: string) => {
  const operation = apiOperations.find((candidate) => candidate.name === name)!;
  return automationRoute(operation.method, apiRoutePath(operation.path));
};

it('admits only run, cancel, compare and export writes, plus reads other than the credential views', () => {
  const writes = apiOperations
    .filter((operation) => operation.method !== 'GET' && admitted(operation.name))
    .map((operation) => operation.name);
  expect(writes.sort()).toEqual([...AUTOMATION_TOKEN_WRITES].sort());
  expect(writes.sort()).toEqual(['cancelRun', 'compareRuns', 'createExport', 'createRun', 'createRunExport']);
  for (const name of [
    'getRun',
    'getRunResult',
    'getExport',
    'listRuns',
    'getInstallationStatus',
    'getInstallationCapacity',
    'listEngines',
  ])
    expect(admitted(name), name).toBe(true);
  for (const name of [
    'getBrowserSession',
    'getAutomationToken',
    'createAutomationToken',
    'deleteAutomationToken',
    'checkInstallationStorage',
    'logoutBrowserSession',
    'pairBrowserSession',
    'openLocalBrowserSession',
    'retryRun',
    'cancelExport',
    'createOrganization',
    'patchInstallationSettings',
    'requestRuntimePool',
    'startUpgradeDrain',
    'activateUpgrade',
    'applyWorkspaceRetention',
    'pinRun',
  ])
    expect(admitted(name), name).toBe(false);
});

it('admits the byte reads, HEAD as GET, and refuses unknown or unrouted requests', () => {
  for (const route of [RUN_ARTIFACT_CONTENT_ROUTE, EXPORT_CONTENT_ROUTE, RUN_EVENT_STREAM_ROUTE]) {
    expect(automationRoute('GET', route)).toBe(true);
    expect(automationRoute('HEAD', route)).toBe(true);
    expect(automationRoute('POST', route)).toBe(false);
  }
  expect(automationRoute('GET', '/api/v2/not-a-route')).toBe(false);
  expect(automationRoute('GET', undefined)).toBe(false);
});
