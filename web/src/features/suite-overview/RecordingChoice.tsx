import { useState } from 'react';
import type { CreateRunRequest, SuiteRevision } from '@beetle/contracts/api';
import { RECORDING_NAMES, RECORDINGS, recordingBytes } from '@beetle/contracts/recordings';
import type { RecordingChoice as Choice, RecordingName, RecordingPaths } from '@beetle/contracts/recordings';
import { Checkbox } from '../../components/Fields.js';
import { formatBytes } from '../run-results/format.js';

const labels: Readonly<Record<RecordingName, string>> = {
  cpuProfile: 'Record a CPU profile',
  memoryProfile: 'Record memory held by function',
};

/** The run's choice of recordings, limited to what the selected revision has a path for. */
export function useRecordings(config: SuiteRevision['config'] | undefined) {
  const [choice, setChoice] = useState<Choice>({});
  const paths = (config as { recordings?: RecordingPaths } | undefined)?.recordings;
  const offered = RECORDING_NAMES.filter((name) => paths?.[RECORDINGS[name].pathKey] !== undefined);
  const attach = (body: CreateRunRequest) => {
    const chosen = offered.filter((name) => choice[name]);
    if (chosen.length) body.recordings = Object.fromEntries(chosen.map((name) => [name, true]));
  };
  const toggle = (name: RecordingName, checked: boolean) => setChoice({ ...choice, [name]: checked });
  return { offered, choice, toggle, attach, addedBytes: recordingBytes(paths, choice) };
}

export function RecordingFields({ recordings }: { recordings: ReturnType<typeof useRecordings> }) {
  if (!recordings.offered.length) return null;
  return (
    <fieldset className="start-run-recordings">
      <legend>Profiles of the service</legend>
      {recordings.offered.map((name) => (
        <Checkbox
          key={name}
          label={labels[name]}
          checked={recordings.choice[name] === true}
          onChange={(event) => recordings.toggle(name, event.target.checked)}
        />
      ))}
      {recordings.addedBytes > 0 && (
        <p>
          Adds up to {formatBytes(recordings.addedBytes)} to this run’s output limit. Profiles name your service’s
          functions and source files, and anyone who can read the run can download them.
        </p>
      )}
    </fieldset>
  );
}
