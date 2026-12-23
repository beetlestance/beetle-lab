import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CreateRunRequest, RunAgentOption, Suite } from '@beetle/contracts/api';
import { readResult, useApi } from '../../app/api.js';
import { useAccess } from '../../app/access.js';
import { queryKeys } from '../../app/queries.js';
import { Select } from '../../components/Fields.js';

type Choice = NonNullable<CreateRunRequest['runOn']>;

/** The select's value for a choice, and back. Empty: the suite's default. */
const toChoice = (value: string): Choice | undefined => {
  if (value === 'any') return { kind: 'any' };
  if (value.startsWith('label:')) return { kind: 'label', label: value.slice(6) };
  return value.startsWith('agent:') ? { kind: 'agent', agentId: value.slice(6) } : undefined;
};
const stored = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const state = (agent: RunAgentOption): string => {
  if (agent.draining) return ', paused';
  if (agent.status === 'offline') return ', offline';
  return agent.status === 'not_ready' ? ', not ready' : '';
};

/** Decision 083: which agent this run goes to. The last choice is remembered for this person and suite. */
export function useRunOn(suite: Suite) {
  const api = useApi();
  const { me } = useAccess();
  const { organizationId, workspaceId } = suite.scope;
  const agents = useQuery({
    queryKey: queryKeys.runAgents(organizationId, workspaceId),
    queryFn: ({ signal }) => readResult(api.listRunAgents({ params: { organizationId, workspaceId }, signal })),
  });
  const params = { organizationId, workspaceId, suiteId: suite.id };
  const suiteLabel = useQuery({
    queryKey: queryKeys.agentLabel(organizationId, workspaceId, suite.id),
    queryFn: ({ signal }) => readResult(api.getSuiteAgentLabel({ params, signal })),
  });
  const key = `beetle.runOn.${me?.id ?? 'local'}.${suite.id}`;
  const [picked, setPicked] = useState(() => stored(key));
  const items = agents.data?.items ?? [];
  const labels = [...new Set(items.filter((agent) => !agent.personal).flatMap((agent) => agent.labels))].sort();
  const fallback = suiteLabel.data?.label ?? null;
  const offered = [
    ...(fallback ? ['any'] : []),
    ...labels.map((label) => `label:${label}`),
    ...items.map((agent) => `agent:${agent.id}`),
  ];
  // A remembered agent that is gone falls back to the default rather than failing the start.
  const value = offered.includes(picked) ? picked : '';
  const remember = () => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Without storage the choice is simply not remembered. */
    }
  };
  return { value, setPicked, remember, choice: toChoice(value), items, labels, fallback };
}

export function RunOnSelect({ runOn }: { runOn: ReturnType<typeof useRunOn> }) {
  const { items, labels, fallback } = runOn;
  // With only the bundled agent there is nothing to choose.
  if (items.length < 2 && labels.length === 0) return null;
  return (
    <Select label="Run on" value={runOn.value} onChange={(event) => runOn.setPicked(event.target.value)}>
      <option value="">{fallback ? `Suite default: agents labelled ${fallback}` : 'Any shared agent'}</option>
      {fallback && <option value="any">Any shared agent</option>}
      {labels.map((label) => (
        <option key={label} value={`label:${label}`}>
          Agents labelled {label}
        </option>
      ))}
      {items.map((agent) => (
        <option key={agent.id} value={`agent:${agent.id}`}>
          {agent.name}
          {agent.personal ? ' (yours)' : ''}
          {state(agent)}
        </option>
      ))}
    </Select>
  );
}
