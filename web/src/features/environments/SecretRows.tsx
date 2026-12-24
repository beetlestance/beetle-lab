import type { EnvironmentSecret } from '@beetle/contracts/api';
import { RowList } from './RowList.js';
import type { Row } from './RowList.js';

const providers = [
  { value: 'env', label: 'Environment variable on the agent' },
  { value: 'mounted', label: 'Mounted file on the agent' },
];
const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

export const secretRows = (secrets: readonly EnvironmentSecret[]): Row[] => secrets.map((item) => ({ ...item }) as Row);
/** A row nobody typed in is left out rather than refused. */
const filled = (rows: readonly Row[]) => rows.filter((row) => row.name || row.locator);
export const secretsOf = (rows: readonly Row[]) => filled(rows) as unknown as EnvironmentSecret[];
export function secretRowProblems(rows: readonly Row[]): string[] {
  const names = filled(rows).map((row) => row.name ?? '');
  return filled(rows).flatMap((row, index) => {
    if (!identifier.test(row.name ?? '')) return [`Secret ${index + 1} needs a name of letters, digits, _ and -.`];
    if (names.indexOf(row.name!) !== index) return [`Secret ${row.name} is listed twice.`];
    return row.locator ? [] : [`Secret ${row.name} needs a binding reference.`];
  });
}
export function SecretRows({ rows, change }: { rows: readonly Row[]; change: (rows: Row[]) => void }) {
  return (
    <RowList
      title="Secret references"
      note="Where the agent finds each secret a suite declares. No secret value is stored here."
      what="secret"
      columns={[
        { key: 'name', label: 'Secret name', maxLength: 64 },
        { key: 'provider', label: 'Comes from', maxLength: 128, options: providers },
        { key: 'locator', label: 'Binding reference', maxLength: 128 },
      ]}
      rows={rows}
      blank={{ name: '', provider: 'env', locator: '' }}
      change={change}
    />
  );
}
