import { Fragment } from 'react';
import type { ReactNode } from 'react';
import type { Environment } from '@beetle/contracts/api';
import { Badge } from '../../components/Badge.js';
import { Table, Td } from '../../components/Table.js';
import { parseEnv } from './envText.js';
import { isProtected, typeText } from './useEnvironments.js';

const columns = [
  { key: 'name', label: 'Name' },
  { key: 'values', label: 'Values' },
  { key: 'secrets', label: 'Secrets' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];
export type EnvironmentLine = {
  environment: Environment;
  /** What a workspace sets, when the table is a workspace's. */
  workspace?: { values: string; secrets: Environment['secrets'] };
};

function Values({ environment, workspace }: EnvironmentLine) {
  const own = parseEnv(workspace?.values ?? '');
  const inherited = parseEnv(environment.values);
  const merged = new Map([...inherited, ...own]);
  if (!merged.size) return <>None</>;
  const note = (name: string) => {
    if (!workspace) return null;
    if (!own.has(name)) return 'inherited';
    return inherited.has(name) ? 'overridden' : 'set here';
  };
  return (
    <dl className="environment-pairs">
      {[...merged].map(([name, value]) => (
        <Fragment key={name}>
          <dt>{name}</dt>
          <dd>
            <span className="number">{value}</span>
            {note(name) && <small>{note(name)}</small>}
          </dd>
        </Fragment>
      ))}
    </dl>
  );
}
function secretNames({ environment, workspace }: EnvironmentLine): string {
  const names = [...environment.secrets, ...(workspace?.secrets ?? [])].map((secret) => secret.name);
  return [...new Set(names)].join(', ') || 'None';
}
function rules({ type, confirm, adminsOnly }: Environment): string {
  return [typeText[type], isProtected({ type, confirm }) ? 'asks for its name' : '', adminsOnly ? 'admins only' : '']
    .filter(Boolean)
    .join(', ');
}
export function EnvironmentTable({
  lines,
  actions,
}: {
  lines: readonly EnvironmentLine[];
  actions: (line: EnvironmentLine) => ReactNode;
}) {
  return (
    <Table className="environment-table" caption="Environments" columns={columns} scrollLabel="Environments">
      {lines.map((line) => (
        <tr key={line.environment.id}>
          <Td>
            <span className="environment-name">{line.environment.name}</span>
            {line.environment.type === 'prod' && <Badge tone="warn">Prod</Badge>}
            <small className="environment-rules">{rules(line.environment)}</small>
          </Td>
          <Td data-label="Values">
            <Values {...line} />
          </Td>
          <Td data-label="Secrets" muted>
            {secretNames(line)}
          </Td>
          <Td className="environment-actions">{actions(line)}</Td>
        </tr>
      ))}
    </Table>
  );
}
