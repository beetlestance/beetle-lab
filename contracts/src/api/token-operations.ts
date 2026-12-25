/**
 * Decisions 077, 079 and 081: what a bearer token may do, one operation at a time. `permissions.ts` says which role an
 * operation needs; this says which token permission it needs. A call needs both, checked on every request with the
 * token owner's current role and grants.
 *
 * Anything in no permission's list is refused to tokens, so a new operation starts refused. `REFUSED_OPERATIONS` is
 * the other half: `tools/check-permissions.ts` fails until every operation and byte route is named in exactly one.
 */

/** The wire names, in the order they are shown. `read` is on every token. */
export const TOKEN_PERMISSIONS = ['read', 'run', 'edit', 'settings', 'agents'] as const;
export type TokenPermission = (typeof TOKEN_PERMISSIONS)[number];
export const TOKEN_PERMISSION_LABELS: Readonly<Record<TokenPermission, string>> = {
  read: 'Read',
  run: 'Run tests',
  edit: 'Edit suites',
  settings: 'Change settings',
  agents: 'Manage agents',
};

/**
 * Which permissions a person can use at all: `installation` is the Owner or an installation Admin, `holds` whether
 * they have at least that role anywhere. Where a permission reaches is decided on each call by the role held there,
 * so an organisation Admin's "Change settings" stays inside that organisation.
 */
export function usablePermissions(person: {
  readonly installation: boolean;
  readonly holds: (least: 'executor' | 'editor' | 'admin') => boolean;
}): TokenPermission[] {
  const { installation, holds } = person;
  const usable = {
    read: true,
    run: installation || holds('executor'),
    edit: installation || holds('editor'),
    settings: installation || holds('admin'),
    agents: installation,
  };
  return TOKEN_PERMISSIONS.filter((permission) => usable[permission]);
}

/** Decision 059's reads. */
const READ_OPERATIONS: ReadonlySet<string> = new Set([
  'getAccessMe',
  'getRunConfig',
  'previewRun',
  'combineSuites',
  'listEnvironments',
  'getEnvironment',
  'listWorkspaceEnvironments',
  'getLocalValues',
  'listEnvironmentSecrets',
  'listWorkspaceSecrets',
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
  'compareRuns',
  'listRuns',
  'getRun',
  'getRunResult',
  'getRunQueue',
  'getRunAgent',
  'listRunAgents',
  'getWorkspacePersonalAgents',
  'listRunEvents',
  'streamRunEvents',
  'listRunArtifacts',
  'getRunProfiles',
  'getRunEndpointChart',
  'downloadRunArtifact',
  'listRunMetricSeries',
  'getRunMetricSamples',
  'getRunMetricOverview',
  'getRunChartHistory',
  'getRunStoppedHistory',
  'getRunLatencyAttribution',
  'getRunLiveMetrics',
  'getRunLiveHistory',
  'getLatestRevisionExport',
  'getRevisionScript',
  'listExports',
  'getExport',
  'getExportProfiles',
  'downloadExport',
]);

const RUN_OPERATIONS: ReadonlySet<string> = new Set([
  'createRun',
  'cancelRun',
  'createExport',
  'createRunExport',
  'putLocalValues',
  'setLocalSecret',
  'deleteLocalSecret',
]);

const EDIT_OPERATIONS: ReadonlySet<string> = new Set([
  'createWorkspace',
  'patchWorkspace',
  'createSuite',
  'patchSuite',
  'createSuiteRevision',
  'createInput',
  'uploadInputChunk',
  'sealInput',
  'putWorkspaceAgentLabel',
  'putSuiteAgentLabel',
]);

const SETTINGS_OPERATIONS: ReadonlySet<string> = new Set([
  'getInstallationSettings',
  'patchInstallationSettings',
  'patchOrganizationSettings',
  'patchWorkspaceSettings',
  'putWorkspacePersonalAgents',
  'requestRuntimePool',
  'createEnvironment',
  'updateEnvironment',
  'archiveEnvironment',
  'putWorkspaceValues',
  'setEnvironmentSecret',
  'deleteEnvironmentSecret',
  'setWorkspaceSecret',
  'deleteWorkspaceSecret',
]);

/** Adding an agent answers with its one-time join token, so this is a permission of its own. */
const AGENT_OPERATIONS: ReadonlySet<string> = new Set(['listAgents', 'createAgent', 'patchAgent', 'revokeAgent']);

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
  'listServiceAccounts',
  'createServiceAccount',
  'patchServiceAccount',
  'deleteServiceAccount',
  'listSeenMachineIdentities',
  'listOrganizationMembers',
  'addOrganizationMember',
  'patchOrganizationMember',
  'deleteOrganizationMember',
  'listWorkspaceAccess',
  'putWorkspaceAccess',
  'deleteWorkspaceAccess',
  'listMyTokens',
  'listAllTokens',
  'createAccessToken',
  'revokeAccessToken',
  'getOAuthRequest',
  'decideOAuthRequest',
  'listAuditLog',
  // Decision 083: a person's own agents are added and removed in the browser.
  'listMyAgents',
  'createMyAgent',
  'revokeMyAgent',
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
  // Not part of any permission.
  'createOrganization',
  'patchOrganization',
  'getOrganizationOverview',
  'createFolder',
  'patchFolder',
  'deleteFolder',
  'deleteSuite',
  'patchInput',
  'deleteInput',
  'retryRun',
  'setRunNote',
  'pinRun',
  'unpinRun',
  'cancelExport',
]);

const GRANTED: Readonly<Record<TokenPermission, ReadonlySet<string>>> = {
  read: READ_OPERATIONS,
  run: RUN_OPERATIONS,
  edit: EDIT_OPERATIONS,
  settings: SETTINGS_OPERATIONS,
  agents: AGENT_OPERATIONS,
};
/** The permission a bearer needs for the operation; `never`: listed or not, no token. */
export type TokenAccess = TokenPermission | 'never';
export function tokenAccess(operation: string): TokenAccess {
  return TOKEN_PERMISSIONS.find((permission) => GRANTED[permission].has(operation)) ?? 'never';
}
/** For the check script. */
export const tokenOperationLists: Readonly<Record<TokenAccess, readonly string[]>> = {
  read: [...READ_OPERATIONS],
  run: [...RUN_OPERATIONS],
  edit: [...EDIT_OPERATIONS],
  settings: [...SETTINGS_OPERATIONS],
  agents: [...AGENT_OPERATIONS],
  never: [...REFUSED_OPERATIONS],
};
