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
      <TextInput
        label="Labels"
        value={props.labels}
        disabled={props.disabled}
        spellCheck={false}
        onChange={(event) => props.setLabels(event.target.value)}
      />
      <p className="access-note">{labelHint}</p>
    </>
  );
}

export function AddAgent({ onClose }: { onClose: () => void }) {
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
      setCreated(await readResult(api.createAgent({ body: { name, labels: parsed! } })));
      await client.invalidateQueries({ queryKey: queryKeys.agents });
    } catch (error) {
      const conflict = error instanceof ApiFailure && error.failure.protocol?.code === 'conflict';
      setFailure(conflict ? 'Another agent already has this name.' : 'The agent was not added. Try again.');
    } finally {
      setBusy(false);
    }
  };
  if (created) return <JoinInstructions created={created} onClose={onClose} />;
  return (
    <Dialog
      title="Add agent"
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
      <AgentFields name={name} labels={labels} disabled={busy} setName={setName} setLabels={setLabels} />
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
        On the agent host, take <code>compose.agent.yml</code> from the same release, put these lines and your
        BEETLE_S3_* store settings in <code>.env</code> next to it, then start it. A backend built from source also
        needs its engine images copied over with <code>docker save</code> and <code>docker load</code>.
      </p>
      <pre className="agents-commands">{environment}</pre>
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
        nameLocked={bundled}
        setName={setName}
        setLabels={setLabels}
      />
      {action.failure && <Banner tone="danger">{action.failure}</Banner>}
    </Dialog>
  );
}
