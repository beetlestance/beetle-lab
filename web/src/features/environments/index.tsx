import './environments.css';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Workspace, WorkspaceEnvironment, WorkspaceScope } from '@beetle/contracts/api';
import { useAdminLocked } from '../../app/access.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState } from '../../components/States.js';
import { EnvironmentTable } from './EnvironmentTable.js';
import { LocalValuesDialog } from './LocalValuesDialog.js';
import { SecretsDialog } from './SecretsDialog.js';
import { useWorkspaceEnvironments } from './useEnvironments.js';
import { WorkspaceValuesDialog } from './WorkspaceValuesDialog.js';

type Open = { kind: 'values' | 'mine' | 'secrets'; item: WorkspaceEnvironment };

function Listing({ scope, items }: { scope: WorkspaceScope; items: readonly WorkspaceEnvironment[] }) {
  const locked = useAdminLocked();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const actions = (item: WorkspaceEnvironment) => (
    <>
      {item.environment.type === 'local' && (
        <Button variant="text" size="sm" onClick={() => setOpen({ kind: 'mine', item })}>
          My values
        </Button>
      )}
      <Button variant="text" size="sm" disabled={locked} onClick={() => setOpen({ kind: 'values', item })}>
        Workspace values
      </Button>
      <Button variant="text" size="sm" onClick={() => setOpen({ kind: 'secrets', item })}>
        Secrets
      </Button>
    </>
  );
  return (
    <>
      <EnvironmentTable
        lines={items.map((item) => ({
          environment: item.environment,
          workspace: { values: item.values, secrets: item.secrets },
        }))}
        actions={(line) => actions(items.find((item) => item.environment.id === line.environment.id)!)}
      />
      {open?.kind === 'values' && <WorkspaceValuesDialog scope={scope} item={open.item} close={close} />}
      {open?.kind === 'secrets' && (
        <SecretsDialog environment={open.item.environment} workspace={scope} close={close} />
      )}
      {open?.kind === 'mine' && (
        <LocalValuesDialog environment={open.item.environment} workspace={scope} close={close} />
      )}
    </>
  );
}
/** Workspace -> Environments: the organisation's, with what this workspace sets. */
export function WorkspaceEnvironments({ workspace }: { workspace: Workspace }) {
  const scope: WorkspaceScope = {
    kind: 'workspace',
    organizationId: workspace.scope.organizationId,
    workspaceId: workspace.id,
  };
  const environments = useWorkspaceEnvironments(scope);
  const manage = <Link to={routes.organizationEnvironments(scope.organizationId)}>Organisation environments</Link>;
  return (
    <section className="content-section environments">
      <h2 className="sr-only">Environments</h2>
      <QueryState query={environments}>
        {(data) =>
          data.items.length ? (
            <>
              <p className="environment-note">
                Defined for the whole organisation in {manage}. What this workspace sets replaces the organisation’s
                value of the same name.
              </p>
              <Listing scope={scope} items={data.items} />
            </>
          ) : (
            <EmptyState title="No environments yet">
              Environments are defined for the whole organisation, in {manage}.
            </EmptyState>
          )
        }
      </QueryState>
    </section>
  );
}
