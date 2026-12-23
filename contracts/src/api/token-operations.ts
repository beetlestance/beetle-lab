/**
 * Decisions 077 and 079: what a bearer token may do, one operation at a time. `permissions.ts` says which role an
 * operation needs; this says whether a token may ask for it at all. The role check still follows, on every request,
 * with the token owner's current role and grants.
 *
 * Anything not in `TOKEN_OPERATIONS` or `MANAGE_OPERATIONS` is refused to tokens, so a new operation starts refused.
 * `REFUSED_OPERATIONS` is the other half of the list: `tools/check-permissions.ts` fails until every operation and
 * byte route is named in exactly one of the three.
 */

/** Every bearer (a personal token or a provider token): decision 059's reads, and start, cancel, compare and export. */
const TOKEN_OPERATIONS: ReadonlySet<string> = new Set([
  'getAccessMe',
  'getOidcSignIn',
  'getInstallationCapacity',
  'getInstallationStatus',
  'listEngines',
  'listOrganizations',
  'getOrganization',
  'getOrganizationSettings',
  'listWorkspaces',
  'getWorkspace',
  'getWorkspaceSettings',
  'getWorkspaceOverview',
  'getWorkspaceAgentLabel',
  'listFolders',
  'listSuites',
  'getSuite',
  'getSuiteAgentLabel',
  'listSuiteRevisions',
  'getSuiteRevision',
  'listInputs',
  'getInput',
  'getInputColumns',
  'listInputUsage',
  'downloadInput',
  'createRun',
  'cancelRun',
  'compareRuns',
  'listRuns',
  'getRun',
  'getRunResult',
  'getRunQueue',
  'getRunAgent',
  'listRunEvents',
  'streamRunEvents',
  'listRunArtifacts',
  'downloadRunArtifact',
  'listRunMetricSeries',
  'getRunMetricSamples',
  'getRunMetricOverview',
  'getRunChartHistory',
  'getRunStoppedHistory',
  'getRunLatencyAttribution',
  'getRunLiveMetrics',
  'getRunLiveHistory',
  'createExport',
  'createRunExport',
  'getLatestRevisionExport',
  'getRevisionScript',
  'listExports',
  'getExport',
  'getExportProfiles',
  'downloadExport',
]);

/** Only a personal token created with "Can manage". */
const MANAGE_OPERATIONS: ReadonlySet<string> = new Set([
  'createWorkspace',
  'patchWorkspace',
  'createSuite',
  'patchSuite',
  'createSuiteRevision',
  'createInput',
  'uploadInputChunk',
  'sealInput',
  'getInstallationSettings',
  'patchInstallationSettings',
  'patchOrganizationSettings',
  'patchWorkspaceSettings',
  'putWorkspaceAgentLabel',
  'putSuiteAgentLabel',
  'requestRuntimePool',
]);

/** Never a token, whatever its owner's role: these need a signed-in browser. */
const REFUSED_OPERATIONS: ReadonlySet<string> = new Set([
  // Sessions, users, roles, grants, service accounts, sign-in settings, tokens and the audit list.
  'openLocalBrowserSession',
  'pairBrowserSession',
  'getBrowserSession',
  'logoutBrowserSession',
  'listAccessUsers',
  'patchAccessUser',
  'transferOwnership',
  'getAccessSettings',
  'patchAccessSettings',
  'listServiceAccounts',
  'createServiceAccount',
  'patchServiceAccount',
  'deleteServiceAccount',
  'listSeenMachineIdentities',
  'listWorkspaceAccess',
  'putWorkspaceAccess',
  'deleteWorkspaceAccess',
  'listMyTokens',
  'listAllTokens',
  'createAccessToken',
  'revokeAccessToken',
  'listAuditLog',
  // Agents: enrolling one mints a credential.
  'listAgents',
  'createAgent',
  'patchAgent',
  'revokeAgent',
  // Upgrades and the storage check.
  'getUpgradeStatus',
  'startUpgradeDrain',
  'cancelUpgradeDrain',
  'activateUpgrade',
  'checkInstallationStorage',
  // Deletion, retirement, retention and record repair.
  'deleteOrganization',
  'deleteWorkspace',
  'getWorkspaceRetirementPreview',
  'previewRunDeletion',
  'previewInstallationRetention',
  'previewOrganizationRetention',
  'previewWorkspaceRetention',
  'applyWorkspaceRetention',
  'listWorkspaceRetention',
  'getWorkspaceRetentionStatus',
  'getWorkspaceRetentionPreview',
  'discardWorkspaceRetention',
  'clearRunSetAside',
  // Not part of either grant.
  'createOrganization',
  'patchOrganization',
  'getOrganizationOverview',
  'createFolder',
  'patchFolder',
  'deleteFolder',
  'patchInput',
  'deleteInput',
  'retryRun',
  'setRunNote',
  'pinRun',
  'unpinRun',
  'cancelExport',
]);

/** `token`: any bearer; `manage`: a token with "Can manage"; `never`: listed or not, no token. */
export type TokenAccess = 'token' | 'manage' | 'never';
export function tokenAccess(operation: string): TokenAccess {
  if (TOKEN_OPERATIONS.has(operation)) return 'token';
  return MANAGE_OPERATIONS.has(operation) ? 'manage' : 'never';
}
/** For the check script. */
export const tokenOperationLists: Readonly<Record<TokenAccess, readonly string[]>> = {
  token: [...TOKEN_OPERATIONS],
  manage: [...MANAGE_OPERATIONS],
  never: [...REFUSED_OPERATIONS],
};
