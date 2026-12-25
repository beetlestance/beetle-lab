import { apiOperations } from './generated/operations.js';
import { EXPORT_CONTENT_ROUTE } from './export-content.js';
import { INPUT_CHUNK_ROUTE, INPUT_CONTENT_ROUTE } from './input-content.js';
import { RUN_ARTIFACT_CONTENT_ROUTE } from './artifact-content.js';
import { RUN_EVENT_STREAM_ROUTE } from './event-stream.js';

const routePath = (path: string): string => path.replace(/\{([A-Za-z]+)\}/g, ':$1');

/**
 * Decision 077: the one permission each route needs. A route without an entry here is refused
 * (deny by default), and `tools/check-permissions.ts` fails when an operation or byte route has none.
 *
 * - `public`: no sign-in (sign-in facts, capacity). `exchange`: a session exchange with its own guard.
 * - `session`: a signed-in browser session, never a bearer. `any`: any signed-in principal, a bearer included.
 * - `filtered`: any signed-in principal; the handler returns only what the principal may see.
 * - `seen`: a principal that can see at least one workspace (a grant, the Viewer default, Owner or Admin); for the
 *   installation health and engine facts a person needs to start a run.
 * - `owner`, `admin`: the Owner; the Owner or an Admin. Browser session only.
 * - `org`: a principal that sees the organization. `ws:read`, `ws:write`, `ws:run`: that role in the workspace;
 *   `ws:run` also starts and exports. `folder:write`: Member in the workspace the folder belongs to.
 * Whether a bearer (personal token or provider token) may ask for an operation is `token-operations.ts`.
 */
export type Need =
  | 'public'
  | 'exchange'
  | 'session'
  | 'any'
  | 'filtered'
  | 'seen'
  | 'owner'
  | 'admin'
  | 'org'
  | 'ws:read'
  | 'ws:write'
  | 'ws:run'
  | 'folder:write';

const operationNeeds: Readonly<Record<string, Need>> = {
  // Namespaces
  listOrganizations: 'filtered',
  createOrganization: 'admin',
  getOrganization: 'org',
  patchOrganization: 'admin',
  deleteOrganization: 'admin',
  listWorkspaces: 'org',
  createWorkspace: 'admin',
  getWorkspace: 'ws:read',
  patchWorkspace: 'admin',
  deleteWorkspace: 'admin',
  listFolders: 'ws:read',
  createFolder: 'ws:write',
  patchFolder: 'folder:write',
  deleteFolder: 'folder:write',
  // Settings and retention
  getInstallationSettings: 'admin',
  patchInstallationSettings: 'admin',
  getOrganizationSettings: 'org',
  patchOrganizationSettings: 'admin',
  getWorkspaceSettings: 'ws:read',
  patchWorkspaceSettings: 'admin',
  previewInstallationRetention: 'admin',
  previewOrganizationRetention: 'admin',
  previewWorkspaceRetention: 'admin',
  applyWorkspaceRetention: 'admin',
  listWorkspaceRetention: 'admin',
  getWorkspaceRetentionStatus: 'admin',
  discardWorkspaceRetention: 'admin',
  getWorkspaceRetentionPreview: 'admin',
  getWorkspaceRetirementPreview: 'admin',
  // Session
  openLocalBrowserSession: 'exchange',
  pairBrowserSession: 'exchange',
  getBrowserSession: 'session',
  logoutBrowserSession: 'session',
  getOidcSignIn: 'public',
  // Suites
  listSuites: 'ws:read',
  createSuite: 'ws:write',
  combineSuites: 'ws:read',
  getSuite: 'ws:read',
  patchSuite: 'ws:write',
  deleteSuite: 'ws:write',
  listSuiteRevisions: 'ws:read',
  createSuiteRevision: 'ws:write',
  getSuiteRevision: 'ws:read',
  // Inputs
  createInput: 'ws:write',
  listInputs: 'ws:read',
  getInput: 'ws:read',
  getInputColumns: 'ws:read',
  listInputUsage: 'ws:read',
  sealInput: 'ws:write',
  deleteInput: 'ws:write',
  patchInput: 'ws:write',
  // Runs
  createRun: 'ws:run',
  listRuns: 'ws:read',
  getRun: 'ws:read',
  getRunConfig: 'ws:read',
  previewRun: 'ws:read',
  // Environments: defined for the organization; a workspace adds values, a person their own local ones.
  listEnvironments: 'org',
  getEnvironment: 'org',
  createEnvironment: 'admin',
  updateEnvironment: 'admin',
  archiveEnvironment: 'admin',
  listWorkspaceEnvironments: 'ws:read',
  putWorkspaceValues: 'admin',
  getLocalValues: 'org',
  putLocalValues: 'org',
  // Decision 088: secrets are listed by name; a value is written and never read back.
  listEnvironmentSecrets: 'org',
  setEnvironmentSecret: 'admin',
  deleteEnvironmentSecret: 'admin',
  listWorkspaceSecrets: 'ws:read',
  setWorkspaceSecret: 'admin',
  deleteWorkspaceSecret: 'admin',
  setLocalSecret: 'org',
  deleteLocalSecret: 'org',
  getRunResult: 'ws:read',
  cancelRun: 'ws:run',
  retryRun: 'ws:write',
  setRunNote: 'ws:write',
  pinRun: 'ws:write',
  unpinRun: 'ws:write',
  clearRunSetAside: 'admin',
  previewRunDeletion: 'ws:write',
  getRunQueue: 'ws:read',
  listRunEvents: 'ws:read',
  listRunArtifacts: 'ws:read',
  getRunProfiles: 'ws:read',
  getRunEndpointChart: 'ws:read',
  listRunMetricSeries: 'ws:read',
  getRunMetricSamples: 'ws:read',
  getRunMetricOverview: 'ws:read',
  getRunChartHistory: 'ws:read',
  getRunStoppedHistory: 'ws:read',
  getRunLatencyAttribution: 'ws:read',
  getRunLiveMetrics: 'ws:read',
  getRunLiveHistory: 'ws:read',
  compareRuns: 'ws:read',
  // Exports
  createExport: 'ws:run',
  createRunExport: 'ws:run',
  getLatestRevisionExport: 'ws:read',
  getRevisionScript: 'ws:read',
  listExports: 'ws:read',
  getExport: 'ws:read',
  cancelExport: 'ws:write',
  getExportProfiles: 'ws:read',
  // Overviews and the installation
  getWorkspaceOverview: 'ws:read',
  getOrganizationOverview: 'admin',
  getInstallationStatus: 'seen',
  getInstallationCapacity: 'public',
  getUpgradeStatus: 'admin',
  startUpgradeDrain: 'admin',
  cancelUpgradeDrain: 'admin',
  activateUpgrade: 'admin',
  requestRuntimePool: 'admin',
  checkInstallationStorage: 'admin',
  listEngines: 'seen',
  // Access (decision 077)
  getAccessMe: 'any',
  listAccessUsers: 'admin',
  patchAccessUser: 'admin',
  transferOwnership: 'owner',
  getAccessSettings: 'admin',
  patchAccessSettings: 'admin',
  listServiceAccounts: 'admin',
  createServiceAccount: 'admin',
  patchServiceAccount: 'admin',
  deleteServiceAccount: 'admin',
  listSeenMachineIdentities: 'admin',
  listWorkspaceAccess: 'admin',
  putWorkspaceAccess: 'admin',
  deleteWorkspaceAccess: 'admin',
  listMyTokens: 'session',
  listAllTokens: 'admin',
  createAccessToken: 'session',
  revokeAccessToken: 'session',
  getOAuthRequest: 'session',
  decideOAuthRequest: 'session',
  listAuditLog: 'admin',
  // Agents (decision 078)
  listAgents: 'admin',
  createAgent: 'admin',
  patchAgent: 'admin',
  revokeAgent: 'admin',
  getWorkspaceAgentLabel: 'ws:read',
  putWorkspaceAgentLabel: 'admin',
  getSuiteAgentLabel: 'ws:read',
  putSuiteAgentLabel: 'ws:write',
  getRunAgent: 'ws:read',
  listRunAgents: 'ws:read',
  listMyAgents: 'session',
  createMyAgent: 'session',
  revokeMyAgent: 'session',
  getWorkspacePersonalAgents: 'ws:read',
  putWorkspacePersonalAgents: 'admin',
};
/** Routes outside the JSON catalogue: the byte transfers. */
const byteNeeds: Readonly<Record<string, Need>> = {
  [`GET ${RUN_ARTIFACT_CONTENT_ROUTE}`]: 'ws:read',
  [`GET ${RUN_EVENT_STREAM_ROUTE}`]: 'ws:read',
  [`GET ${EXPORT_CONTENT_ROUTE}`]: 'ws:read',
  [`GET ${INPUT_CONTENT_ROUTE}`]: 'ws:read',
  [`PUT ${INPUT_CHUNK_ROUTE}`]: 'ws:write',
};
/** The names byte routes go by, in the token lists and, for the one that changes something, in the audit list. */
const byteNames: Readonly<Record<string, string>> = {
  [`GET ${RUN_ARTIFACT_CONTENT_ROUTE}`]: 'downloadRunArtifact',
  [`GET ${RUN_EVENT_STREAM_ROUTE}`]: 'streamRunEvents',
  [`GET ${EXPORT_CONTENT_ROUTE}`]: 'downloadExport',
  [`GET ${INPUT_CONTENT_ROUTE}`]: 'downloadInput',
  [`PUT ${INPUT_CHUNK_ROUTE}`]: 'uploadInputChunk',
};
/**
 * Operations the generic audit hook skips: the handler or the store writes its own row, or, for
 * `uploadInputChunk`, the rows of the `createInput` and `sealInput` around it record the upload.
 */
export const SELF_AUDITED: ReadonlySet<string> = new Set([
  'patchAccessUser',
  'transferOwnership',
  'patchAccessSettings',
  'createServiceAccount',
  'patchServiceAccount',
  'deleteServiceAccount',
  'putWorkspaceAccess',
  'deleteWorkspaceAccess',
  'createAccessToken',
  'revokeAccessToken',
  'uploadInputChunk',
]);

/** Changes a signed-in person makes on a `session` route that still get a generic audit row (decision 083). */
export const AUDITED_SESSION: ReadonlySet<string> = new Set(['createMyAgent', 'revokeMyAgent']);

const routeKeys: ReadonlyMap<string, { name: string; need: Need | undefined }> = new Map([
  ...apiOperations.map(
    (operation) =>
      [
        `${operation.method} ${routePath(operation.path)}`,
        { name: operation.name as string, need: operationNeeds[operation.name] },
      ] as const,
  ),
  ...Object.entries(byteNeeds).map(([key, need]) => [key, { name: byteNames[key] ?? key, need }] as const),
]);
export function routeNeed(method: string, url: string | undefined): { name: string; need: Need } | undefined {
  const entry = routeKeys.get(`${method === 'HEAD' ? 'GET' : method} ${url ?? ''}`);
  return entry?.need === undefined ? undefined : { name: entry.name, need: entry.need };
}
/** For the check script: every operation and byte route with the need it maps to, or undefined. */
export function permissionTable(): { key: string; name: string; need: Need | undefined }[] {
  return [...routeKeys].map(([key, value]) => ({ key, ...value }));
}
export const mappedOperationNames: readonly string[] = Object.keys(operationNeeds);
