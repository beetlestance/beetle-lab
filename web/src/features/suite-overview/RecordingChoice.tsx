import { useState } from 'react';
import type { CreateRunRequest, SuiteRevision } from '@beetle/contracts/api';
import { isOwnMachine, RECORDING_NAMES, RECORDINGS, recordingBytes } from '@beetle/contracts/recordings';
import type { RecordingChoice as Choice, RecordingName, RecordingPaths } from '@beetle/contracts/recordings';
import { Checkbox } from '../../components/Fields.js';
import { formatBytes } from '../run-results/format.js';

const labels: Readonly<Record<RecordingName, string>> = {
  cpuProfile: 'Record a CPU profile',
  memoryProfile: 'Record memory held by function',
  heapSnapshot: 'Take a heap snapshot after the load',
};

/** The run's choice of recordings, limited to what the selected revision has a path for. */
export function useRecordings(config: SuiteRevision['config'] | undefined) {
  const [chosenBoxes, setChoice] = useState<Choice>({});
  const saved = config as { recordings?: RecordingPaths; target?: string } | undefined;
  const paths = saved?.recordings;
  const offered = RECORDING_NAMES.filter((name) => paths?.[RECORDINGS[name].pathKey] !== undefined);
  // Only a service on the agent's own machine gives a snapshot; the server refuses any other.
  const ownMachine = typeof saved?.target === 'string' && isOwnMachine(saved.target);
  const choice: Choice = ownMachine ? chosenBoxes : { ...chosenBoxes, heapSnapshot: false };
  const names = offered.filter((name) => choice[name]);
  /** As a request sends it; nothing when none is chosen. */
  const chosen: CreateRunRequest['recordings'] = names.length
    ? Object.fromEntries(names.map((name) => [name, true]))
    : undefined;
  const attach = (body: CreateRunRequest) => {
    if (chosen) body.recordings = chosen;
  };
  const toggle = (name: RecordingName, checked: boolean) => setChoice({ ...chosenBoxes, [name]: checked });
  return { offered, choice, chosen, toggle, attach, ownMachine, addedBytes: recordingBytes(paths, choice) };
}

function SnapshotWarning({ ownMachine }: { ownMachine: boolean }) {
  if (!ownMachine)
    return (
      <p>
        No heap snapshot here: it is taken only from a target on the agent’s own machine, such as localhost or
        host.docker.internal.
      </p>
    );
  return (
    <p>
      Heap snapshots work with Node.js services only. A heap snapshot can hold passwords, tokens or user data. It is
      kept as long as the run, and only an Owner or Admin can delete the run; an S3 bucket with versioning may keep an
      old copy. Taking one pauses the service and can need many times its heap in extra memory.
    </p>
  );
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
          disabled={name === 'heapSnapshot' && !recordings.ownMachine}
          onChange={(event) => recordings.toggle(name, event.target.checked)}
        />
      ))}
      {recordings.offered.includes('heapSnapshot') && <SnapshotWarning ownMachine={recordings.ownMachine} />}
      {recordings.addedBytes > 0 && (
        <p>
          Adds up to {formatBytes(recordings.addedBytes)} to this run’s output limit. Profiles name your service’s
          functions and source files, and anyone who can read the run can download them.
        </p>
      )}
    </fieldset>
  );
}
