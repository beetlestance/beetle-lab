import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentItem } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Status } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { EmptyState, LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { AddAgent } from './dialogs.js';
import { RevokeAgent, size, statuses } from './shared.js';
import '../access/access.css';
import './agents.css';

const columns = [
  { key: 'name', label: 'Agent' },
  { key: 'status', label: 'Status' },
  { key: 'capacity', label: 'Capacity' },
  { key: 'runs', label: 'Running', numeric: true },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];

/** Profile / My agents (decision 083): the machines that run only their owner's tests. */
export function MyAgents() {
  const api = useApi();
  const { isAdmin, me } = useAccess();
  const query = useQuery({
    queryKey: queryKeys.myAgents,
    queryFn: ({ signal }) => readResult(api.listMyAgents({ signal })),
    refetchInterval: 5000,
  });
  const [adding, setAdding] = useState(false);
  const mayAdd = isAdmin || me?.grants.some((grant) => grant.role === 'member') === true;
  return (
    <section className="content-section access-view">
      <h1>My agents</h1>
      <p>
        An agent on your own machine takes only the runs you start on it by name, so you can test what you are running
        locally. Nobody else can run on it. A workspace offers it only when an Owner or Admin allows personal agents
        there.
      </p>
      <QueryState query={query} loading={<LoadingState variant="table" rows={2} label="Loading your agents…" />}>
        {({ items, enrolment }) => (
          <>
            <div className="access-toolbar">
              <Button variant="primary" disabled={!mayAdd || enrolment !== 'available'} onClick={() => setAdding(true)}>
                Add agent
              </Button>
            </div>
            {enrolment !== 'available' && <p>Remote agents are off on this installation. Ask an administrator.</p>}
            {items.length === 0 ? (
              <EmptyState compact title="You have no agents">
                Add one to run tests from your own machine.
              </EmptyState>
            ) : (
              <Table caption="Your agents" columns={columns} className="access-table" scrollLabel="Your agents">
                {items.map((agent) => (
                  <OwnRow key={agent.id} agent={agent} />
                ))}
              </Table>
            )}
          </>
        )}
      </QueryState>
      {adding && <AddAgent own onClose={() => setAdding(false)} />}
    </section>
  );
}

function OwnRow({ agent }: { agent: AgentItem }) {
  const [revoking, setRevoking] = useState(false);
  const status = statuses[agent.status];
  return (
    <tr>
      <th scope="row">{agent.name}</th>
      <Td data-label="Status">
        <Status tone={status.tone}>{status.label}</Status>
        {agent.draining && <small className="access-sub">Paused by an administrator</small>}
      </Td>
      <Td data-label="Capacity">{size(agent.capacity)}</Td>
      <Td data-label="Running" numeric>
        {agent.activeRuns}
      </Td>
      <Td className="access-row-actions">
        <Button size="sm" variant="text" aria-label={`Revoke ${agent.name}`} onClick={() => setRevoking(true)}>
          {agent.status === 'pending' ? 'Remove' : 'Revoke'}
        </Button>
        {revoking && <RevokeAgent agent={agent} own onClose={() => setRevoking(false)} />}
      </Td>
    </tr>
  );
}
