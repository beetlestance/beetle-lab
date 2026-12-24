import './environments.css';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Environment, Organization } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { LocalValuesDialog } from './LocalValuesDialog.js';
import { SecretsDialog } from './SecretsDialog.js';
import { useOrganizationEnvironments } from './useEnvironments.js';

type Open = { kind: 'values' | 'secrets'; environment: Environment };
function Locals({ organization, open }: { organization: Organization; open: (next: Open) => void }) {
  const environments = useOrganizationEnvironments(organization.id);
  return (
    <section>
      <h2>{organization.name}</h2>
      <QueryState query={environments}>
        {(data) => {
          const local = data.items.filter((item) => item.type === 'local');
          if (!local.length) return <p className="environment-note">No local environment here.</p>;
          return (
            <ul className="environment-local">
              {local.map((item) => (
                <li key={item.id}>
                  <span className="environment-name">{item.name}</span>
                  <Button size="sm" onClick={() => open({ kind: 'values', environment: item })}>
                    Change my values for {item.name}
                  </Button>
                  <Button size="sm" onClick={() => open({ kind: 'secrets', environment: item })}>
                    Secrets for {item.name}
                  </Button>
                </li>
              ))}
            </ul>
          );
        }}
      </QueryState>
    </section>
  );
}
/** A person's own values for every local environment they can see. */
export function MyLocalValues() {
  const api = useApi();
  const organizations = useQuery({
    queryKey: queryKeys.organizations,
    queryFn: ({ signal }) => readResult(api.listOrganizations({ query: { limit: 100 }, signal })),
  });
  const [open, setOpen] = useState<Open | null>(null);
  return (
    <section className="content-section environments">
      <h1>My local values</h1>
      <p className="environment-note">
        Your own values and agent for local environments, such as the port your service listens on. Only you can change
        them; runs you start keep them, so workspace members can see them on those runs.
      </p>
      <QueryState query={organizations}>
        {(data) =>
          data.items.map((organization) => <Locals key={organization.id} organization={organization} open={setOpen} />)
        }
      </QueryState>
      {open?.kind === 'values' && <LocalValuesDialog environment={open.environment} close={() => setOpen(null)} />}
      {open?.kind === 'secrets' && <SecretsDialog environment={open.environment} close={() => setOpen(null)} />}
    </section>
  );
}
