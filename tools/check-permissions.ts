import { apiOperations, mappedOperationNames, permissionTable, tokenOperationLists } from '@beetle/contracts/api';
import type { Need } from '@beetle/contracts/api';

/**
 * Decision 077: every operation of the public API and every byte route maps to one permission, and the table
 * names nothing that does not exist. A route added without a permission fails here and is refused at runtime.
 * Decisions 079 and 081: every one is also named in exactly one token list, and no token list reaches past what it may.
 */
const failures: string[] = [];
/** The roles an operation may need before a permission can list it at all. */
const reachable: Readonly<Record<string, ReadonlySet<Need>>> = {
  read: new Set<Need>(['public', 'any', 'filtered', 'seen', 'org', 'ws:read']),
  run: new Set<Need>(['ws:run']),
  edit: new Set<Need>(['ws:write', 'org:admin', 'ws:admin']),
  settings: new Set<Need>(['admin', 'org:admin', 'ws:admin']),
  agents: new Set<Need>(['admin']),
};
/**
 * Operations no token may ever reach, written out on purpose as a second copy: the 'never' list must equal
 * this one, so moving any of them to another list, or dropping one, fails here and needs both files changed.
 */
const FORBIDDEN: readonly string[] = `
  openLocalBrowserSession pairBrowserSession getBrowserSession logoutBrowserSession listAccessUsers patchAccessUser
  transferOwnership listServiceAccounts createServiceAccount
  patchServiceAccount deleteServiceAccount listSeenMachineIdentities listOrganizationMembers addOrganizationMember
  patchOrganizationMember deleteOrganizationMember listWorkspaceAccess putWorkspaceAccess
  deleteWorkspaceAccess listMyTokens listAllTokens createAccessToken revokeAccessToken getOAuthRequest decideOAuthRequest listAuditLog getUpgradeStatus startUpgradeDrain cancelUpgradeDrain activateUpgrade
  listMyAgents createMyAgent revokeMyAgent
  checkInstallationStorage deleteOrganization deleteWorkspace getWorkspaceRetirementPreview previewRunDeletion
  previewInstallationRetention previewOrganizationRetention previewWorkspaceRetention applyWorkspaceRetention
  listWorkspaceRetention getWorkspaceRetentionStatus getWorkspaceRetentionPreview discardWorkspaceRetention
  clearRunSetAside createOrganization patchOrganization getOrganizationOverview createFolder patchFolder
  deleteFolder deleteSuite patchInput deleteInput retryRun setRunNote pinRun unpinRun cancelExport
`
  .trim()
  .split(/\s+/);
function checkForbidden(): void {
  const never = new Set<string>(tokenOperationLists.never);
  for (const name of FORBIDDEN) if (!never.has(name)) failures.push(`A token must never reach ${name}`);
  for (const name of never)
    if (!FORBIDDEN.includes(name)) failures.push(`Add ${name} to the forbidden operations of this check`);
}
/**
 * Changes of the caller's own settings and of nothing else, which a token of that list may make although the route
 * asks only for membership of the organisation. Each is named: a token list reaches no other such change.
 */
const OWN: Readonly<Record<string, string>> = {
  putLocalValues: 'run',
  setLocalSecret: 'run',
  deleteLocalSecret: 'run',
};
const excepted = (name: string, access: string) => access === 'never' || name === 'getAccessMe' || OWN[name] === access;
function checkTokenLists(): void {
  const lists = Object.entries(tokenOperationLists) as [keyof typeof tokenOperationLists, readonly string[]][];
  const needs = new Map(permissionTable().map((entry) => [entry.name, entry.need]));
  for (const name of needs.keys()) {
    const found = lists.filter(([, names]) => names.includes(name)).length;
    if (found !== 1) failures.push(`${name} must be in exactly one token list, found in ${found}`);
  }
  for (const [access, names] of lists) {
    for (const name of names) {
      const need = needs.get(name);
      if (need === undefined) failures.push(`Token list names an unknown operation: ${name}`);
      else if (excepted(name, access)) continue;
      else if (!reachable[access]?.has(need)) failures.push(`A token must never reach ${name}`);
    }
  }
}
for (const entry of permissionTable()) {
  if (entry.need === undefined) failures.push(`No permission for ${entry.key}`);
  // A change is audited under its route name, and the store refuses an action over 64 characters.
  if (!entry.key.startsWith('GET ') && entry.name.length > 64) failures.push(`Name too long to audit: ${entry.name}`);
}
const names = new Set<string>(apiOperations.map((operation) => operation.name));
for (const name of mappedOperationNames) {
  if (!names.has(name)) failures.push(`Permission for an unknown operation: ${name}`);
}
checkTokenLists();
checkForbidden();
if (failures.length) throw new Error(failures.join('\n'));
console.log(`Checked ${permissionTable().length} routes for a permission.`);
