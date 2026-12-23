import { useState } from 'react';
import type { RunPreview, WorkspaceScope } from '@beetle/contracts/api';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { Select, TextInput } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { LocalValuesDialog } from '../environments/LocalValuesDialog.js';
import type { AgentOption } from '../environments/AgentDefault.js';
import { formatBytes } from '../run-results/format.js';
import { clock } from './plan.js';
import type { StartEnvironment } from './useStartEnvironment.js';

function Refusals({ preview }: { preview: RunPreview }) {
  return (
    <>
      {preview.problems.length > 0 && (
        <Banner tone="danger" title="This run cannot start">
          <ul className="start-run-list">
            {preview.problems.map((item) => (
              <li key={`${item.code} ${item.path} ${item.message}`}>{item.message}</li>
            ))}
          </ul>
        </Banner>
      )}
      {preview.refusal && <Banner tone="danger">{preview.refusal}.</Banner>}
      {preview.machineAddress && preview.environment.type !== 'local' && (
        <Banner tone="warning">This address only works on one machine: choose the agent that can reach it.</Banner>
      )}
    </>
  );
}
const orNone = (items: readonly string[]) =>
  items.length ? (
    <ul className="start-run-list">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  ) : (
    'None'
  );
function limitItems({ limits }: RunPreview['environment']): string[] {
  const { maxRequestsPerSecond: rate, maxDurationMs: duration } = limits;
  return [
    ...(rate === null ? [] : [`${rate} requests a second`]),
    ...(duration === null ? [] : [`${duration / 1000} s a run`]),
  ];
}
const levels: Record<RunPreview['values'][number]['level'], string> = {
  organization: 'organisation',
  workspace: 'workspace',
  suite: 'suite',
  person: 'yours',
};
const sources: Record<RunPreview['agentFrom'], string> = {
  request: 'chosen for this run',
  person: 'your default',
  environment: 'the environment’s default',
  none: '',
};
function agentText({ agent, agentFrom }: RunPreview, agents: readonly AgentOption[]): string {
  if (!agent) return 'Any shared agent';
  const name =
    agent.kind === 'agent'
      ? (agents.find((item) => item.id === agent.agentId)?.name ?? 'One chosen agent')
      : agent.kind === 'label'
        ? `Agents labelled ${agent.label}`
        : 'Any shared agent';
  return `${name}, ${sources[agentFrom]}`;
}
/** Everything the run would use, so what is started is what was read. */
function PreviewFacts({ preview, agents }: { preview: RunPreview; agents: readonly AgentOption[] }) {
  const peak = preview.peakRequestsPerSecond;
  return (
    <dl className="start-run-facts">
      <dt>Address</dt>
      <dd className="number">{preview.address ?? 'None'}</dd>
      <dt>Values</dt>
      <dd>{orNone(preview.values.map((item) => `${item.name} = ${item.value} (${levels[item.level]})`))}</dd>
      <dt>Secrets</dt>
      <dd>{orNone(preview.secrets.map((item) => `${item.name} (${item.provider} ${item.locator})`))}</dd>
      <dt>Files</dt>
      <dd>{orNone(preview.files.map((file) => `${file.name}, ${formatBytes(file.bytes)}`))}</dd>
      <dt>Requests</dt>
      <dd>{orNone(preview.requests.map((item) => `${item.method} ${item.path}`))}</dd>
      <dt>Peak load</dt>
      <dd>
        {peak === null ? 'No bound: a request has no wait' : `${peak} ${peak === 1 ? 'request' : 'requests'} a second`}, up to{' '}
        {clock(preview.durationMs)}
      </dd>
      <dt>Pass rules</dt>
      <dd>{orNone(preview.passRules)}</dd>
      <dt>Runs on</dt>
      <dd>
        {agentText(preview, agents)}
        {preview.agentLabels.length > 0 && `. Must be labelled ${preview.agentLabels.join(' and ')}`}
      </dd>
      <dt>Limits</dt>
      <dd>{limitItems(preview.environment).join(', ') || 'None'}</dd>
    </dl>
  );
}
function MyValues({ preview, scope }: { preview: RunPreview; scope: WorkspaceScope }) {
  const [open, setOpen] = useState(false);
  if (preview.environment.type !== 'local') return null;
  return (
    <p className="start-run-note">
      {preview.values.some((item) => item.level === 'person') &&
        'The run keeps your own values, and workspace members can see them on it. '}
      <Button variant="text" size="sm" onClick={() => setOpen(true)}>
        My local values
      </Button>
      {open && <LocalValuesDialog environment={preview.environment} workspace={scope} close={() => setOpen(false)} />}
    </p>
  );
}
type ChoiceProps = { scope: WorkspaceScope; start: StartEnvironment; agents: readonly AgentOption[] };
export function EnvironmentChoice({ scope, start, agents }: ChoiceProps) {
  if (!start.needed) return null;
  const { environment, preview } = start;
  return (
    <>
      <Select
        label="Environment"
        value={start.id}
        placeholder="Choose an environment"
        onChange={(event) => start.choose(event.target.value)}
      >
        {start.choices.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </Select>
      {environment && (
        <QueryState query={preview}>
          {(data) => (
            <>
              <Refusals preview={data} />
              <PreviewFacts preview={data} agents={agents} />
              <p className="start-run-note">Values are not secret: everyone who can read the workspace sees them.</p>
              <MyValues preview={data} scope={scope} />
            </>
          )}
        </QueryState>
      )}
      {environment?.confirm && (
        <TextInput
          label={`Type ${environment.name} to start a run there`}
          value={start.typed}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => start.setTyped(event.target.value)}
        />
      )}
    </>
  );
}
