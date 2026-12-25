import './environments.css';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Environment } from '@beetle/contracts/api';
import { useAdminLocked } from '../../app/access.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState } from '../../components/States.js';
import { ArchiveDialog } from './ArchiveDialog.js';
import { EnvironmentDialog } from './EnvironmentDialog.js';
import { EnvironmentTable } from './EnvironmentTable.js';
import { LocalValuesDialog } from './LocalValuesDialog.js';
import { SecretsDialog } from './SecretsDialog.js';
import { useOrganizationEnvironments } from './useEnvironments.js';

type Open =
  | { kind: 'edit'; environment: Environment | null }
  | { kind: 'archive'; environment: Environment }
  | { kind: 'mine' | 'secrets'; environment: Environment };

function Actions({ environment, open }: { environment: Environment; open: (next: Open) => void }) {
  const locked = useAdminLocked();
  return (
    <>
      {environment.type === 'local' && (
        <Button variant="text" size="sm" onClick={() => open({ kind: 'mine', environment })}>
          My values
        </Button>
      )}
      <Button variant="text" size="sm" disabled={locked} onClick={() => open({ kind: 'edit', environment })}>
        Change
      </Button>
      <Button variant="text" size="sm" onClick={() => open({ kind: 'secrets', environment })}>
        Secrets
      </Button>
      <Button variant="text" size="sm" disabled={locked} onClick={() => open({ kind: 'archive', environment })}>
        Archive
      </Button>
    </>
  );
}
function Opened({ organizationId, open, close }: { organizationId: string; open: Open; close: () => void }) {
  if (open.kind === 'edit')
    return <EnvironmentDialog organizationId={organizationId} environment={open.environment} close={close} />;
  if (open.kind === 'archive') return <ArchiveDialog environment={open.environment} close={close} />;
  if (open.kind === 'secrets') return <SecretsDialog environment={open.environment} close={close} />;
  return <LocalValuesDialog environment={open.environment} close={close} />;
}
function Listing({ organizationId, items }: { organizationId: string; items: readonly Environment[] }) {
  const locked = useAdminLocked();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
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
          <EnvironmentTable
            lines={items.map((environment) => ({ environment }))}
            actions={(line) => <Actions environment={line.environment} open={setOpen} />}
          />
        </>
      ) : (
        <EmptyState title="No environments yet" actions={add}>
          An environment holds the values, secret references and limits for one place you test, such as stage. Without
          one, a suite runs against its own target.
        </EmptyState>
      )}
      {open && <Opened organizationId={organizationId} open={open} close={close} />}
    </>
  );
}
/** Organisation -> Environments. Its Admins change them; everyone else in it sees them. */
export function OrganizationEnvironments({ organizationId }: { organizationId: string }) {
  const environments = useOrganizationEnvironments(organizationId);
  return (
    <section className="content-section environments">
      <p className="environment-note">
        <Link to={routes.organization(organizationId)}>Back to the organisation</Link>
      </p>
      <h1>Environments</h1>
      <p className="environment-note">
        Every workspace of the organisation uses these. A workspace can set its own values over them.
      </p>
      <QueryState query={environments}>
        {(data) => <Listing organizationId={organizationId} items={data.items} />}
      </QueryState>
    </section>
  );
}
