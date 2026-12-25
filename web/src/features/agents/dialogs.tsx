import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AgentEnrolment, AgentItem } from '@beetle/contracts/api';
import { ApiFailure, readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { TextInput } from '../../components/Fields.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { labelList } from './labels.js';

const namePattern = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const labelHint = 'Comma separated, for example eu, big. Lowercase letters, digits, dot, dash and underscore.';

function AgentFields(props: {
  name: string;
  labels: string;
  disabled: boolean;
  nameLocked?: boolean;
  /** A person's own agent takes only runs that name it, so it needs no labels. */
  unlabelled?: boolean | undefined;
  setName: (value: string) => void;
  setLabels: (value: string) => void;
}) {
  return (
    <>
      <TextInput
        label="Name"
        value={props.name}
        disabled={props.disabled || props.nameLocked}
        onChange={(event) => props.setName(event.target.value)}
      />
      {!props.unlabelled && (
        <>
          <TextInput
            label="Labels"
            value={props.labels}
            disabled={props.disabled}
            spellCheck={false}
            onChange={(event) => props.setLabels(event.target.value)}
          />
          <p className="access-note">{labelHint}</p>
        </>
      )}
    </>
  );
}

const refusal = (error: unknown): string => {
  const code = error instanceof ApiFailure ? error.failure.protocol?.code : undefined;
  if (code === 'conflict') return 'Another agent already has this name.';
  // The server says which limit was reached.
  if (code === 'capacity_unavailable' && error instanceof ApiFailure)
    return `${error.message}. Revoke one you no longer use.`;
  return 'The agent was not added. Try again.';
};

/** `own`: the person's own agent (decision 083); otherwise a shared one. */
export function AddAgent({ own, onClose }: { own?: boolean; onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [labels, setLabels] = useState('');
  const [created, setCreated] = useState<AgentEnrolment | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const parsed = labelList(labels);
  const add = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const call = own ? api.createMyAgent({ body: { name } }) : api.createAgent({ body: { name, labels: parsed! } });
      setCreated(await readResult(call));
      await client.invalidateQueries({ queryKey: own ? queryKeys.myAgents : queryKeys.agents });
    } catch (error) {
      setFailure(refusal(error));
    } finally {
      setBusy(false);
    }
  };
  if (created) return <JoinInstructions created={created} onClose={onClose} />;
  return (
    <Dialog
      title={own ? 'Add your agent' : 'Add agent'}
      onClose={onClose}
      dismissible={!busy}
      description="You get a join token that works once, within one hour."
      actions={
        <>
          <Button variant="text" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!namePattern.test(name) || !parsed}
            loading={busy}
            loadingLabel="Adding…"
            onClick={() => void add()}
          >
            Add agent
          </Button>
        </>
      }
    >
      <AgentFields
        name={name}
        labels={labels}
        disabled={busy}
        unlabelled={own}
        setName={setName}
        setLabels={setLabels}
      />
      {failure && <Banner tone="danger">{failure}</Banner>}
    </Dialog>
  );
}

function JoinInstructions({ created, onClose }: { created: AgentEnrolment; onClose: () => void }) {
  const environment = [
    `BEETLE_BACKEND=${created.backend}`,
    `BEETLE_JOIN_TOKEN=${created.token}`,
    `BEETLE_HOME=${created.home}`,
    `BEETLE_INSTANCE=${created.instance}`,
  ].join('\n');
  return (
    <Dialog
      title={`Join ${created.agent.name}`}
      onClose={onClose}
      description="The token is shown only now."
      actions={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <p>
        On the agent host, take <code>compose.agent.yml</code> from the same release, put these lines in{' '}
        <code>.env</code> next to it, then start it. A backend built from source also needs its engine images copied
        over with <code>docker save</code> and <code>docker load</code>.
      </p>
      <pre className="agents-commands">{environment}</pre>
      <p className="access-note">
        <code>BEETLE_BACKEND</code> is how the agent host reaches this backend: a web address ending <code>/agent</code>
        , or <code>host:port</code>. Change it if that host needs another one.
      </p>
      <pre className="agents-commands">docker compose -f compose.agent.yml up -d</pre>
    </Dialog>
  );
}

export function EditAgent({ agent, onClose }: { agent: AgentItem; onClose: () => void }) {
  const api = useApi();
  const action = useAccessAction([queryKeys.agents]);
  const [name, setName] = useState(agent.name);
  const [labels, setLabels] = useState(agent.labels.join(', '));
  const parsed = labelList(labels);
  const bundled = agent.kind === 'bundled';
  const save = () =>
    void action
      .run(() =>
        api.patchAgent({ params: { agentId: agent.id }, body: { labels: parsed!, ...(bundled ? {} : { name }) } }),
      )
      .then((done) => done && onClose());
  return (
    <Dialog
      title={`Edit ${agent.name}`}
      onClose={onClose}
      dismissible={!action.busy}
      description="A workspace or suite can require one of an agent's labels."
      actions={
        <>
          <Button variant="text" disabled={action.busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!parsed || (!bundled && !namePattern.test(name))}
            loading={action.busy}
            loadingLabel="Saving…"
            onClick={save}
          >
            Save
          </Button>
        </>
      }
    >
      <AgentFields
        name={name}
        labels={labels}
        disabled={action.busy}
        unlabelled={agent.owner !== null}
        nameLocked={bundled}
        setName={setName}
        setLabels={setLabels}
      />
      {action.failure && <Banner tone="danger">{action.failure}</Banner>}
    </Dialog>
  );
}
