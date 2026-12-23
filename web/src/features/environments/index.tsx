import './environments.css';
import { useState } from 'react';
import type { Environment, Workspace, WorkspaceScope } from '@beetle/contracts/api';
import { useAdminLocked } from '../../app/access.js';
import { Badge } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { ArchiveDialog } from './ArchiveDialog.js';
import { EnvironmentDialog } from './EnvironmentDialog.js';
import { isProtected, serviceNames, useEnvironments } from './useEnvironments.js';

type Open = { kind: 'edit'; environment: Environment | null } | { kind: 'archive'; environment: Environment };

const columns = [
  { key: 'name', label: 'Name' },
  { key: 'addresses', label: 'Addresses by service' },
  { key: 'label', label: 'Agent label' },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

function Line({ environment, open }: { environment: Environment; open: (next: Open) => void }) {
  const locked = useAdminLocked();
  return (
    <tr>
      <Td>
        <span className="environment-name">{environment.name}</span>
        {isProtected(environment) && <Badge tone="warn">Protected</Badge>}
      </Td>
      <Td>
        {environment.services.length ? (
          <dl className="environment-addresses">
            {environment.services.map((entry) => (
              <div key={entry.service}>
                <dt>{entry.service}</dt>
                <dd className="number">{entry.address}</dd>
              </div>
            ))}
          </dl>
        ) : (
          'None'
        )}
      </Td>
      <Td muted>{environment.agentLabel ?? 'Any agent'}</Td>
      <Td className="environment-actions">
        <Button variant="text" size="sm" disabled={locked} onClick={() => open({ kind: 'edit', environment })}>
          Change
        </Button>
        <Button variant="text" size="sm" disabled={locked} onClick={() => open({ kind: 'archive', environment })}>
          Archive
        </Button>
      </Td>
    </tr>
  );
}
function Listing({ scope, items }: { scope: WorkspaceScope; items: readonly Environment[] }) {
  const locked = useAdminLocked();
  const [open, setOpen] = useState<Open | null>(null);
  const add = (
    <Button
      variant="primary"
      disabled={locked || items.length >= 16}
      onClick={() => setOpen({ kind: 'edit', environment: null })}
    >
      New environment
    </Button>
  );
  return (
    <>
      {items.length ? (
        <>
          <div className="environment-toolbar">{add}</div>
          <Table caption="Environments" columns={columns} scrollLabel="Environments">
            {items.map((environment) => (
              <Line key={environment.id} environment={environment} open={setOpen} />
            ))}
          </Table>
        </>
      ) : (
        <EmptyState title="No environments yet" actions={add}>
          An environment holds the addresses, variables, secret references and limits for one place you test, such as
          stage. Without one, a suite runs against its own target.
        </EmptyState>
      )}
      {open?.kind === 'edit' && (
        <EnvironmentDialog
          scope={scope}
          environment={open.environment}
          services={serviceNames(items)}
          close={() => setOpen(null)}
        />
      )}
      {open?.kind === 'archive' && <ArchiveDialog environment={open.environment} close={() => setOpen(null)} />}
    </>
  );
}
/** Workspace -> Environments. Only owners and admins change them; everyone who can read the workspace sees them. */
export function WorkspaceEnvironments({ workspace }: { workspace: Workspace }) {
  const scope: WorkspaceScope = {
    kind: 'workspace',
    organizationId: workspace.scope.organizationId,
    workspaceId: workspace.id,
  };
  const environments = useEnvironments(scope);
  return (
    <section className="content-section environments">
      <h2 className="sr-only">Environments</h2>
      <QueryState query={environments}>{(data) => <Listing scope={scope} items={data.items} />}</QueryState>
    </section>
  );
}
