import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentItem, AgentList } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Status } from '../../components/Badge.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { QueryState } from '../../components/QueryState.js';
import { LoadingState } from '../../components/States.js';
import { Table, Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmAction } from '../access/ConfirmAction.js';
import { when } from '../access/format.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { AddAgent, EditAgent } from './dialogs.js';
import './agents.css';

export { SuiteAgentLabel, WorkspaceAgentLabel } from './RequiredLabel.js';
export { RunAgentName } from './RunAgentName.js';

const columns = [
  { key: 'name', label: 'Agent' },
  { key: 'status', label: 'Status' },
  { key: 'version', label: 'Version' },
  { key: 'capacity', label: 'Capacity' },
  { key: 'labels', label: 'Labels' },
  { key: 'runs', label: 'Running', numeric: true },
  { key: 'actions', label: <span className="sr-only">Actions</span> },
];
const unavailable: Record<Exclude<AgentList['enrolment'], 'available'>, string> = {
  link_disabled:
    'To add a remote agent, start the backend with compose.agents.yml and set BEETLE_AGENT_LINK_URL to the address agents can reach.',
  local_store:
    'Remote agents read run inputs from your S3 store, and this installation keeps files on local disk. Move it to S3 first.',
};

/** Settings / Installation / Agents (decision 078). */
export function Agents() {
  const api = useApi();
  const query = useQuery({
    queryKey: queryKeys.agents,
    queryFn: ({ signal }) => readResult(api.listAgents({ signal })),
    refetchInterval: 5000,
  });
  const [adding, setAdding] = useState(false);
  return (
    <div className="access-view">
      <QueryState query={query} loading={<LoadingState variant="table" rows={2} label="Loading agents…" />}>
        {({ items, enrolment }) => (
          <>
            {enrolment !== 'available' && (
              <Banner tone="neutral" live={false} title="Remote agents are off">
                <p>{unavailable[enrolment]}</p>
              </Banner>
            )}
            <div className="access-toolbar">
              <Button variant="primary" disabled={enrolment !== 'available'} onClick={() => setAdding(true)}>
                Add agent
              </Button>
            </div>
            <Table caption="Agents" columns={columns} className="access-table" scrollLabel="Agents">
              {items.map((agent) => (
                <AgentRow key={agent.id} agent={agent} />
              ))}
            </Table>
          </>
        )}
      </QueryState>
      {adding && <AddAgent onClose={() => setAdding(false)} />}
    </div>
  );
}

const statuses: Record<AgentItem['status'], { tone: 'pass' | 'warn' | 'fail'; label: string }> = {
  ready: { tone: 'pass', label: 'Connected' },
  not_ready: { tone: 'warn', label: 'Connected, not ready' },
  offline: { tone: 'warn', label: 'Offline' },
  pending: { tone: 'warn', label: 'Waiting to join' },
  revoked: { tone: 'fail', label: 'Revoked' },
};
const size = (capacity: AgentItem['capacity']) =>
  capacity
    ? `${(capacity.cpuMillis / 1000).toLocaleString()} CPU, ${(capacity.memoryBytes / 1024 ** 3).toFixed(1)} GiB`
    : 'Not reported';

function AgentRow({ agent }: { agent: AgentItem }) {
  const status = statuses[agent.status];
  return (
    <tr>
      <th scope="row">
        {agent.name}
        <small className="access-sub">{agent.kind === 'bundled' ? 'Bundled with this installation' : 'Remote'}</small>
      </th>
      <Td data-label="Status">
        <Status tone={status.tone}>{status.label}</Status>
        {agent.draining && <small className="access-sub">Draining: takes no new runs</small>}
        {agent.status === 'offline' && agent.kind === 'remote' && (
          <small className="access-sub">Last seen {when(agent.lastSeenAt)}</small>
        )}
        {agent.status === 'pending' && <small className="access-sub">Token expires {when(agent.tokenExpiresAt)}</small>}
      </Td>
      <Td data-label="Version" muted>
        {agent.release ?? (agent.kind === 'bundled' ? 'Same as the backend' : 'Not reported')}
      </Td>
      <Td data-label="Capacity">{size(agent.capacity)}</Td>
      <Td data-label="Labels">{agent.labels.length ? agent.labels.join(', ') : 'None'}</Td>
      <Td data-label="Running" numeric>
        {agent.activeRuns}
      </Td>
      <Td className="access-row-actions">{agent.status !== 'revoked' && <AgentActions agent={agent} />}</Td>
    </tr>
  );
}

function AgentActions({ agent }: { agent: AgentItem }) {
  const api = useApi();
  const toast = useToast();
  const drain = useAccessAction([queryKeys.agents]);
  const [open, setOpen] = useState<'edit' | 'revoke' | null>(null);
  const flip = () =>
    void drain
      .run(() => api.patchAgent({ params: { agentId: agent.id }, body: { draining: !agent.draining } }))
      .then((done) => done && toast.show(`${agent.name} ${agent.draining ? 'takes runs again' : 'is draining'}.`));
  return (
    <>
      <Button size="sm" variant="text" aria-label={`Edit ${agent.name}`} onClick={() => setOpen('edit')}>
        Edit
      </Button>
      {agent.status !== 'pending' && (
        <Button
          size="sm"
          variant="text"
          disabled={drain.busy}
          aria-label={`${agent.draining ? 'Resume' : 'Drain'} ${agent.name}`}
          onClick={flip}
        >
          {agent.draining ? 'Resume' : 'Drain'}
        </Button>
      )}
      {agent.kind === 'remote' && (
        <Button size="sm" variant="text" aria-label={`Revoke ${agent.name}`} onClick={() => setOpen('revoke')}>
          {agent.status === 'pending' ? 'Remove' : 'Revoke'}
        </Button>
      )}
      {drain.failure && <small className="field-error">{drain.failure}</small>}
      {open === 'edit' && <EditAgent agent={agent} onClose={() => setOpen(null)} />}
      {open === 'revoke' && <RevokeAgent agent={agent} onClose={() => setOpen(null)} />}
    </>
  );
}

function RevokeAgent({ agent, onClose }: { agent: AgentItem; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([queryKeys.agents]);
  const pending = agent.status === 'pending';
  const revoke = () =>
    void action
      .run(() => api.revokeAgent({ params: { agentId: agent.id } }))
      .then((done) => {
        if (!done) return;
        toast.show(pending ? `${agent.name} is removed.` : `${agent.name} is revoked.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={pending ? `Remove ${agent.name}?` : `Revoke ${agent.name}?`}
      action={pending ? 'Remove' : 'Revoke'}
      typed={agent.activeRuns > 0 ? agent.name : undefined}
      busy={action.busy}
      failure={action.failure}
      onConfirm={revoke}
      onClose={onClose}
    >
      {pending
        ? 'Its join token stops working.'
        : 'It is disconnected at once and can never reconnect. Its unfinished runs end as errored (runtime lost). To let it finish first, drain it instead.'}
    </ConfirmAction>
  );
}
