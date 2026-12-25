import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgentItem, AgentList } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { useAccess } from '../../app/access.js';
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
import { RevokeAgent, size, statuses } from './shared.js';
import './agents.css';

export { SuiteAgentLabel, WorkspaceAgentLabel } from './RequiredLabel.js';
export { RunAgentName } from './RunAgentName.js';
export { MyAgents } from './MyAgents.js';
export { RunOnSelect, useRunOn } from './RunOn.js';
export { PersonalAgentsSetting } from './PersonalAgents.js';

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
    'To add a remote agent, set BEETLE_AGENT_LINK_URL and restart the backend. Use the address agents reach, ending /agent (https://lab.example.com/agent), or host:port with compose.agents.yml.',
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

function AgentName({ agent }: { agent: AgentItem }) {
  const owner = agent.owner?.mine ? 'yours' : agent.owner?.name;
  return (
    <>
      {agent.name}
      <small className="access-sub">{agent.kind === 'bundled' ? 'Bundled with this installation' : 'Remote'}</small>
      {agent.owner && <small className="access-sub">Personal: {owner}. Only its owner can run on it.</small>}
    </>
  );
}

function AgentRow({ agent }: { agent: AgentItem }) {
  const status = statuses[agent.status];
  return (
    <tr>
      <th scope="row">
        <AgentName agent={agent} />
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
      <Ownership agent={agent} />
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

/** Only a shared remote agent, or your own, and only as a person who can own one. */
const mayOwn = (agent: AgentItem, via: string | undefined): boolean =>
  agent.kind === 'remote' && agent.owner?.mine !== false && via !== 'local';

/** Decision 083: take a shared agent as your own, or share yours again. */
function Ownership({ agent }: { agent: AgentItem }) {
  const api = useApi();
  const toast = useToast();
  const { me } = useAccess();
  const action = useAccessAction([queryKeys.agents]);
  const [asking, setAsking] = useState(false);
  const mine = agent.owner?.mine === true;
  if (!mayOwn(agent, me?.via)) return null;
  const title = mine ? 'Share' : 'Make mine';
  const change = () =>
    void action
      .run(() => api.patchAgent({ params: { agentId: agent.id }, body: { personal: !mine } }))
      .then((done) => {
        if (!done) return;
        toast.show(mine ? `${agent.name} is shared again.` : `${agent.name} is now yours alone.`);
        setAsking(false);
      });
  return (
    <>
      <Button size="sm" variant="text" aria-label={`${title}: ${agent.name}`} onClick={() => setAsking(true)}>
        {title}
      </Button>
      {asking && (
        <ConfirmAction
          title={mine ? `Share ${agent.name} again?` : `Make ${agent.name} your own?`}
          action={title}
          busy={action.busy}
          failure={action.failure}
          onConfirm={change}
          onClose={() => setAsking(false)}
        >
          {mine
            ? 'Other people’s runs can go to it again, with their suites and input files.'
            : 'It takes only runs you start on it by name. Runs others have queued for this agent by name stay queued until they cancel them; other queued runs go to another agent. Runs already on it finish.'}
        </ConfirmAction>
      )}
    </>
  );
}
