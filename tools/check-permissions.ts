import { apiOperations, mappedOperationNames, permissionTable, tokenOperationLists } from '@beetle/contracts/api';
import type { Need } from '@beetle/contracts/api';

/**
 * Decision 077: every operation of the public API and every byte route maps to one permission, and the table
 * names nothing that does not exist. A route added without a permission fails here and is refused at runtime.
 * Decision 079: every one is also named in exactly one token list, and no token list reaches past what it may.
 */
const failures: string[] = [];
/** The roles an operation may need before a token of that kind can be given it at all. */
const reachable: Readonly<Record<'token' | 'manage', ReadonlySet<Need>>> = {
  token: new Set<Need>(['public', 'any', 'filtered', 'seen', 'org', 'ws:read', 'ws:run']),
  manage: new Set<Need>(['org', 'ws:read', 'ws:write', 'admin']),
};
/** Operations no token list may ever hold, whatever a later edit of the lists says. */
const FORBIDDEN =
  /(Access|Token|ServiceAccount|MachineIdentit|Ownership|Upgrade|StorageCheck|Audit|Retention|Retirement|Session|^delete|^revoke|^createAgent|SetAside|Deletion)/;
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
      else if (access === 'never' || name === 'getAccessMe') continue;
      else if (!reachable[access].has(need) || FORBIDDEN.test(name)) failures.push(`A token must never reach ${name}`);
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
if (failures.length) throw new Error(failures.join('\n'));
console.log(`Checked ${permissionTable().length} routes for a permission.`);
