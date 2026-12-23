import type { RunPreview } from '@beetle/contracts/api';
import { Banner } from '../../components/Banner.js';
import { Select, TextInput } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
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
const files = (preview: RunPreview) =>
  preview.files.map(
    (file) =>
      `${file.kind === 'dataset' ? 'Dataset' : 'Body of'} ${file.id}: ${
        file.from === 'environment' ? 'own file' : 'shared file'
      }, ${formatBytes(file.bytes)}`,
  );
/** Everything the run would use, so what is started is what was read. */
function PreviewFacts({ preview }: { preview: RunPreview }) {
  const peak = preview.peakRequestsPerSecond;
  return (
    <dl className="start-run-facts start-run-preview-facts">
      <dt>Address</dt>
      <dd className="number">{preview.address ?? 'None'}</dd>
      <dt>Variables</dt>
      <dd>{orNone(preview.variables.map((item) => `${item.name} = ${item.value}`))}</dd>
      <dt>Secrets</dt>
      <dd>{orNone(preview.secrets.map((item) => `${item.name} (${item.provider} ${item.locator})`))}</dd>
      <dt>Files</dt>
      <dd>{orNone(files(preview))}</dd>
      <dt>Requests</dt>
      <dd>{orNone(preview.requests.map((item) => `${item.method} ${item.path}`))}</dd>
      <dt>Peak load</dt>
      <dd>
        {peak === null ? 'No bound: a request has no wait' : `${peak} requests a second`}, up to{' '}
        {clock(preview.durationMs)}
      </dd>
      <dt>Pass rules</dt>
      <dd>{orNone(preview.passRules)}</dd>
      <dt>Agent labels</dt>
      <dd>{preview.agentLabels.join(', ') || 'Any agent'}</dd>
      <dt>Limits</dt>
      <dd>{limitItems(preview.environment).join(', ') || 'None'}</dd>
    </dl>
  );
}
export function EnvironmentChoice({ start }: { start: StartEnvironment }) {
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
              <PreviewFacts preview={data} />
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
