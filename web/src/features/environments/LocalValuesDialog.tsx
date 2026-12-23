import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Environment, LocalValues, WorkspaceScope } from '@beetle/contracts/api';
import { useAccess } from '../../app/access.js';
import { readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { QueryState } from '../../components/QueryState.js';
import { Dialog } from '../../components/Dialog.js';
import { useToast } from '../../components/Toast.js';
import { useWrite } from '../suites/useWrite.js';
import { AgentDefault, agentProblem } from './AgentDefault.js';
import type { AgentChoice, AgentOption } from './AgentDefault.js';
import { envProblems } from './envText.js';
import { SaveDialog } from './SaveDialog.js';
import { ValuesField } from './ValuesField.js';

type Draft = { values: string; agent: AgentChoice };
type Props = {
  environment: Environment;
  /** Where the dialog was opened: its agents are offered as your default, else only your own personal ones. */
  workspace?: WorkspaceScope | undefined;
  close: () => void;
};

function useWorkspaceAgents(workspace: WorkspaceScope | undefined): readonly AgentOption[] | undefined {
  const api = useApi();
  const { organizationId = '', workspaceId = '' } = workspace ?? {};
  const query = useQuery({
    queryKey: queryKeys.runAgents(organizationId, workspaceId),
    enabled: !!workspace,
    queryFn: ({ signal }) => readResult(api.listRunAgents({ params: { organizationId, workspaceId }, signal })),
  });
  return query.data?.items;
}
function useMyAgents(wanted: boolean): readonly AgentOption[] | undefined {
  const api = useApi();
  const { me } = useAccess();
  const query = useQuery({
    queryKey: ['my-agents-options'],
    enabled: wanted && !!me && me.via !== 'local',
    queryFn: ({ signal }) => readResult(api.listMyAgents({ signal })),
  });
  return query.data?.items;
}
function useAgentOptions(workspace: WorkspaceScope | undefined): readonly AgentOption[] {
  const here = useWorkspaceAgents(workspace);
  const mine = useMyAgents(!workspace);
  return (workspace ? here : mine) ?? [];
}
function Form({ environment, workspace, close, saved }: Props & { saved: LocalValues }) {
  const api = useApi();
  const client = useQueryClient();
  const toast = useToast();
  const { organizationId } = environment.scope;
  const [draft, setDraft] = useState<Draft>({ values: saved.values, agent: saved.agent });
  const [errors, setErrors] = useState<string[]>([]);
  const agents = useAgentOptions(workspace);
  const write = useWrite<Draft & { requestId: string }, LocalValues>(
    (body, signal) =>
      api.putLocalValues({
        params: { organizationId, environmentId: environment.id },
        body: { ...body, scope: environment.scope, expectedVersion: saved.version },
        signal,
      }),
    () => client.invalidateQueries({ queryKey: queryKeys.organization(organizationId) }),
  );
  useEffect(() => {
    if (!write.value) return;
    toast.show('Your local values are saved.');
    close();
  }, [write.value]);
  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    write.newIntent();
  };
  function save() {
    const found = [...envProblems(draft.values), ...agentProblem(draft.agent)].slice(0, 8);
    setErrors(found);
    if (!found.length) void write.submit({ ...draft, requestId: crypto.randomUUID() });
  }
  return (
    <SaveDialog
      title={`My values for ${environment.name}`}
      description="They apply only to runs you start. A run keeps what it used, so workspace members can see them on your runs."
      errors={errors}
      write={write}
      save={save}
      close={close}
    >
      <ValuesField
        label="My values"
        value={draft.values}
        change={(values) => change({ values })}
        inherited={[{ from: 'organisation', values: environment.values }]}
      />
      <p className="environment-note">A value set here also replaces the workspace’s and a suite’s.</p>
      <AgentDefault
        label="My default agent"
        none="The environment’s default"
        value={draft.agent}
        change={(agent) => change({ agent })}
        agents={agents}
        named
      />
    </SaveDialog>
  );
}
/** One person's own values and agent for a local environment. */
export function LocalValuesDialog(props: Props) {
  const api = useApi();
  const { organizationId } = props.environment.scope;
  const query = useQuery({
    queryKey: [...queryKeys.organization(organizationId), 'local-values', props.environment.id],
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) =>
      readResult(api.getLocalValues({ params: { organizationId, environmentId: props.environment.id }, signal })),
  });
  if (query.data) return <Form {...props} saved={query.data} />;
  return (
    <Dialog title={`My values for ${props.environment.name}`} onClose={props.close}>
      <QueryState query={query}>{() => null}</QueryState>
    </Dialog>
  );
}
