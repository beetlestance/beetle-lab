import { useState } from 'react';
import type { CreateRunRequest, SuiteRevision } from '@beetle/contracts/api';
import { RECORDING_NAMES, RECORDINGS, recordingBytes, snapshotRefusal } from '@beetle/contracts/recordings';
import type { RecordingChoice as Choice, RecordingName, RecordingPaths } from '@beetle/contracts/recordings';
import type { StartEnvironment } from './useStartEnvironment.js';
import { Checkbox } from '../../components/Fields.js';
import { formatBytes } from '../run-results/format.js';

const labels: Readonly<Record<RecordingName, string>> = {
  cpuProfile: 'Record a CPU profile',
  memoryProfile: 'Record memory held by function',
  heapSnapshot: 'Take a heap snapshot after the load',
};

type NoSnapshot = 'prod' | 'prod_host' | 'target' | 'unchosen' | 'checking' | 'unknown';
const NO_SNAPSHOT: Readonly<Record<NoSnapshot, string>> = {
  prod: 'No heap snapshot here: a prod environment never gives one.',
  prod_host: 'No heap snapshot here: this address belongs to a prod environment.',
  target:
    'No heap snapshot here: a suite without environments gives one only from a target on the agent’s own machine, such as localhost or host.docker.internal.',
  unchosen: 'Choose an environment first: local and stage ones may give a heap snapshot, a prod one never does.',
  checking: 'Checking whether this address may give a heap snapshot.',
  unknown:
    'No heap snapshot for now: the preview of this environment failed, so it is not known whether one is allowed.',
};

/**
 * Why no snapshot is offered; null when one is. In an environment its preview answers, which is asked without the
 * recordings: clearing the choice never asks it again. Until it has answered nothing is offered, and so nothing sent.
 */
export function noSnapshotIn(start: StartEnvironment, revision: SuiteRevision | undefined): NoSnapshot | null {
  if (!start.needed) return snapshotRefusal(null, revision?.config.target);
  if (!start.environment) return 'unchosen';
  if (start.environment.type === 'prod') return 'prod';
  const { preview } = start;
  if (preview.isSuccess) return preview.data.snapshotRefusal;
  return preview.isPending ? 'checking' : 'unknown';
}

/**
 * The run's choice of recordings, limited to what the selected revision has a path for, and without a snapshot where
 * none may be taken.
 */
export function useRecordings(config: SuiteRevision['config'] | undefined, noSnapshot: NoSnapshot | null) {
  const [chosenBoxes, setChoice] = useState<Choice>({});
  const paths = (config as { recordings?: RecordingPaths } | undefined)?.recordings;
  const offered = RECORDING_NAMES.filter((name) => paths?.[RECORDINGS[name].pathKey] !== undefined);
  const choice: Choice = noSnapshot ? { ...chosenBoxes, heapSnapshot: false } : chosenBoxes;
  const names = offered.filter((name) => choice[name]);
  /** As a request sends it; nothing when none is chosen. */
  const chosen: CreateRunRequest['recordings'] = names.length
    ? Object.fromEntries(names.map((name) => [name, true]))
    : undefined;
  const attach = (body: CreateRunRequest) => {
    if (chosen) body.recordings = chosen;
  };
  const toggle = (name: RecordingName, checked: boolean) => setChoice({ ...chosenBoxes, [name]: checked });
  return { offered, choice, chosen, toggle, attach, noSnapshot, addedBytes: recordingBytes(paths, choice) };
}

function SnapshotWarning({ noSnapshot }: { noSnapshot: NoSnapshot | null }) {
  if (noSnapshot) return <p>{NO_SNAPSHOT[noSnapshot]}</p>;
  return (
    <p>
      Heap snapshots work with Node.js services only. A heap snapshot can hold passwords, tokens or user data. It is
      kept as long as the run, and only an Admin of the organisation can delete the run; an S3 bucket with versioning
      may keep an old copy. Taking one pauses the service and can need many times its heap in extra memory.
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
          disabled={name === 'heapSnapshot' && recordings.noSnapshot !== null}
          onChange={(event) => recordings.toggle(name, event.target.checked)}
        />
      ))}
      {recordings.offered.includes('heapSnapshot') && <SnapshotWarning noSnapshot={recordings.noSnapshot} />}
      {recordings.addedBytes > 0 && (
        <p>
          Adds up to {formatBytes(recordings.addedBytes)} to this run’s output limit. Profiles name your service’s
          functions and source files, and anyone who can read the run can download them.
        </p>
      )}
    </fieldset>
  );
}
