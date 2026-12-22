import { apiOperations, BEARER_NEEDS, mappedOperationNames, permissionTable } from '@beetle/contracts/api';

/**
 * Decision 077: every operation of the public API and every byte route maps to one permission, and the table
 * names nothing that does not exist. A route added without a permission fails here and is refused at runtime.
 */
const failures: string[] = [];
for (const entry of permissionTable()) {
  if (entry.need === undefined) failures.push(`No permission for ${entry.key}`);
  // A change is audited under its route name, and the store refuses an action over 64 characters.
  if (!entry.key.startsWith('GET ') && entry.name.length > 64) failures.push(`Name too long to audit: ${entry.name}`);
}
const names = new Set<string>(apiOperations.map((operation) => operation.name));
for (const name of mappedOperationNames) {
  if (!names.has(name)) failures.push(`Permission for an unknown operation: ${name}`);
}
for (const need of ['session', 'admin', 'owner'] as const) {
  if (BEARER_NEEDS.has(need)) failures.push(`A bearer must never satisfy ${need}`);
}
if (failures.length) throw new Error(failures.join('\n'));
console.log(`Checked ${permissionTable().length} routes for a permission.`);
