import { apiOperations } from './generated/operations.js';
import { EXPORT_CONTENT_ROUTE } from './export-content.js';
import { INPUT_CHUNK_ROUTE, INPUT_CONTENT_ROUTE } from './input-content.js';
import { RUN_ARTIFACT_CONTENT_ROUTE } from './artifact-content.js';
import { RUN_EVENT_STREAM_ROUTE } from './event-stream.js';

const routePath = (path: string): string => path.replace(/\{([A-Za-z]+)\}/g, ':$1');

/**
 * Decisions 077 and 100: the one permission each route needs. A route without an entry here is refused
 * (deny by default), and `tools/check-permissions.ts` fails when an operation or byte route has none.
 *
 * - `public`: no sign-in (sign-in facts, capacity). `exchange`: a session exchange with its own guard.
 * - `session`: a signed-in browser session, never a bearer. `any`: any signed-in principal, a bearer included.
 * - `filtered`: any signed-in principal; the handler returns only what the principal may see.
 * - `seen`: a principal with a role somewhere; for the installation health and engine facts a person needs to start
 *   a run.
 * - `owner`, `admin`: the Owner; the Owner or an installation Admin.
 * - `org`: a principal that sees the organization. `org:admin`: its Admin, or the Owner or an installation Admin; the
 *   capacity part of an organisation's settings is refused to its own Admin (`enforceBody`).
 * - `ws:read`, `ws:run`, `ws:write`, `ws:admin`: at least Viewer, Executor, Editor, or the organisation's Admin, in the
 *   workspace. `folder:write`: Editor in the workspace the folder belongs to.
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
  | 'org:admin'
  | 'ws:read'
  | 'ws:write'
  | 'ws:run'
  | 'ws:admin'
  | 'folder:write';

const operationNeeds: Readonly<Record<string, Need>> = {
  // Namespaces
  listOrganizations: 'filtered',
  createOrganization: 'admin',
  getOrganization: 'org',
  patchOrganization: 'org:admin',
  deleteOrganization: 'admin',
  listWorkspaces: 'org',
  createWorkspace: 'org:admin',
  getWorkspace: 'ws:read',
  patchWorkspace: 'ws:admin',
  deleteWorkspace: 'ws:admin',
  listFolders: 'ws:read',
  createFolder: 'ws:write',
  patchFolder: 'folder:write',
  deleteFolder: 'folder:write',
  // Settings and retention
  getInstallationSettings: 'admin',
  patchInstallationSettings: 'admin',
  getOrganizationSettings: 'org',
  patchOrganizationSettings: 'org:admin',
  getWorkspaceSettings: 'ws:read',
  patchWorkspaceSettings: 'ws:admin',
  previewInstallationRetention: 'admin',
  previewOrganizationRetention: 'org:admin',
  previewWorkspaceRetention: 'ws:admin',
  applyWorkspaceRetention: 'ws:admin',
  listWorkspaceRetention: 'ws:admin',
  getWorkspaceRetentionStatus: 'ws:admin',
  discardWorkspaceRetention: 'ws:admin',
  getWorkspaceRetentionPreview: 'ws:admin',
  getWorkspaceRetirementPreview: 'ws:admin',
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
  createEnvironment: 'org:admin',
  updateEnvironment: 'org:admin',
  archiveEnvironment: 'org:admin',
  listWorkspaceEnvironments: 'ws:read',
  putWorkspaceValues: 'ws:admin',
  getLocalValues: 'org',
  putLocalValues: 'org',
  // Decision 088: secrets are listed by name; a value is written and never read back.
  listEnvironmentSecrets: 'org',
  setEnvironmentSecret: 'org:admin',
  deleteEnvironmentSecret: 'org:admin',
  listWorkspaceSecrets: 'ws:read',
  setWorkspaceSecret: 'ws:admin',
  deleteWorkspaceSecret: 'ws:admin',
  setLocalSecret: 'org',
  deleteLocalSecret: 'org',
  getRunResult: 'ws:read',
  cancelRun: 'ws:run',
  retryRun: 'ws:run',
  setRunNote: 'ws:write',
  pinRun: 'ws:write',
  unpinRun: 'ws:write',
  // It frees what a lost run held on a shared agent.
  clearRunSetAside: 'admin',
  // A preview holds one of the organisation's few cleanup batches, so it needs the role that can apply or discard it.
  previewRunDeletion: 'ws:admin',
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
  cancelExport: 'ws:run',
  getExportProfiles: 'ws:read',
  // Overviews and the installation
  getWorkspaceOverview: 'ws:read',
  getOrganizationOverview: 'org:admin',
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
  listServiceAccounts: 'admin',
  createServiceAccount: 'admin',
  patchServiceAccount: 'admin',
  deleteServiceAccount: 'admin',
  listSeenMachineIdentities: 'admin',
  listOrganizationMembers: 'org:admin',
  addOrganizationMember: 'org:admin',
  patchOrganizationMember: 'org:admin',
  deleteOrganizationMember: 'org:admin',
  listWorkspaceAccess: 'ws:admin',
  putWorkspaceAccess: 'ws:admin',
  deleteWorkspaceAccess: 'ws:admin',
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
  putWorkspaceAgentLabel: 'ws:admin',
  getSuiteAgentLabel: 'ws:read',
  putSuiteAgentLabel: 'ws:write',
  getRunAgent: 'ws:read',
  listRunAgents: 'ws:read',
  listMyAgents: 'session',
  createMyAgent: 'session',
  revokeMyAgent: 'session',
  getWorkspacePersonalAgents: 'ws:read',
  putWorkspacePersonalAgents: 'ws:admin',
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
  'createServiceAccount',
  'patchServiceAccount',
  'deleteServiceAccount',
  'addOrganizationMember',
  'patchOrganizationMember',
  'deleteOrganizationMember',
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
