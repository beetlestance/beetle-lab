import { Badge } from '../../components/Badge.js';
import { Select } from '../../components/Fields.js';
import { Card } from '../suite-editor/fields.js';
import type { InputCatalog } from '../suite-editor/fields.js';
import { inputRef, isObj, text } from '../suite-editor/model.js';
import type { Obj } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';
import { fileBodies, fileDatasets } from './part.js';
import type { Entry, FileChoice, InputPin } from './part.js';

type Slot = { kind: 'datasets' | 'bodies'; id: string; label: string; shared: unknown; json: boolean | null };

function slots(config: Config, entry: Entry): Slot[] {
  return [
    ...fileDatasets(config).map((dataset) => ({
      kind: 'datasets' as const,
      id: text(dataset.id),
      label: `Dataset ${text(dataset.id)}`,
      shared: dataset.input,
      json: dataset.kind === 'json',
    })),
    ...fileBodies(config)
      .filter((request) => entry.requests.includes(text(request.id)))
      .map((request) => ({
        kind: 'bodies' as const,
        id: text(request.id),
        label: `Body of ${text(request.name)}`,
        shared: (request.body as Obj).input,
        json: null,
      })),
  ];
}
const pinId = (value: unknown) => (isObj(value) ? text(value.id).toLowerCase() : '');

function FileRow({
  slot,
  choice,
  inputs,
  choose,
}: {
  slot: Slot;
  choice: FileChoice | undefined;
  inputs: InputCatalog;
  choose: (next: FileChoice | null) => void;
}) {
  const own = choice?.use === 'own' ? choice.input : null;
  const value = !choice ? '' : own ? own.id.toLowerCase() : 'shared';
  const files = inputs.choices.filter(
    (file) => slot.json === null || file.name.toLowerCase().endsWith('.json') === slot.json,
  );
  const sharedName = inputs.name(pinId(slot.shared));
  function select(next: string) {
    if (next === 'shared') return choose({ id: slot.id, use: 'shared' });
    const file = files.find((item) => item.id.toLowerCase() === next);
    if (file) choose({ id: slot.id, use: 'own', input: inputRef(file) as InputPin });
  }
  return (
    <li className="suite-environment-file">
      <Select
        label={slot.label}
        value={value}
        placeholder="Choose a file"
        error={choice ? undefined : 'No file chosen'}
        onChange={(event) => select(event.target.value)}
      >
        <option value="shared">Same as shared{sharedName ? ` (${sharedName})` : ''}</option>
        {own && !files.some((file) => file.id.toLowerCase() === value) && <option value={value}>Saved file</option>}
        {files.map((file) => (
          <option key={file.id} value={file.id.toLowerCase()}>
            {file.name}
          </option>
        ))}
      </Select>
      {own && <Badge tone="accent">Own file</Badge>}
    </li>
  );
}
/** One row per file: the environment's own, or an explicit choice of the shared one. */
export function FileRows({
  config,
  entry,
  change,
  inputs,
}: {
  config: Config;
  entry: Entry;
  change: (entry: Entry) => void;
  inputs: InputCatalog;
}) {
  const rows = slots(config, entry);
  if (!rows.length) return null;
  const choose = (slot: Slot, next: FileChoice | null) =>
    change({
      ...entry,
      [slot.kind]: [...entry[slot.kind].filter((item) => item.id !== slot.id), ...(next ? [next] : [])],
    });
  return (
    <Card title="Files">
      <ul className="editor-list">
        {rows.map((slot) => (
          <FileRow
            key={`${slot.kind}-${slot.id}`}
            slot={slot}
            choice={entry[slot.kind].find((item) => item.id === slot.id)}
            inputs={inputs}
            choose={(next) => choose(slot, next)}
          />
        ))}
      </ul>
    </Card>
  );
}
