import type { SqlRow } from '../connection.js';
import type { TokenPermission } from '../../../../domain/access/index.js';
import { num } from './common.js';

/** One column each; Read is every token's and has none. The order is the order they are shown in. */
const COLUMNS = [
  ['run', 'can_run'],
  ['edit', 'can_edit'],
  ['settings', 'can_settings'],
  ['agents', 'can_agents'],
] as const;
export const PERMISSION_COLUMNS = COLUMNS.map(([, column]) => column).join(',');
/** An assignment that leaves a token Run tests, if it had it, and nothing further. */
export const PLAIN_ONLY = 'can_edit=0,can_settings=0,can_agents=0';

export function permissionsOf(row: SqlRow): TokenPermission[] {
  return ['read', ...COLUMNS.filter(([, column]) => num(row, column) === 1).map(([permission]) => permission)];
}
export function permissionValues(permissions: readonly TokenPermission[]): number[] {
  return COLUMNS.map(([permission]) => (permissions.includes(permission) ? 1 : 0));
}
