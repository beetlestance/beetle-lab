import { SemanticError } from '../namespaces/index.js';
import { chosenRecordings, recordingBytes } from '@beetle/contracts/recordings';
import type { RecordingChoice, RecordingPaths } from '@beetle/contracts/recordings';
import type { Run } from '@beetle/contracts/api';

export interface OutputRoom {
  readonly neededBytes: number;
  readonly allowedBytes: number;
}
/** The recordings' space does not fit the run's output limit; nothing is started with less. */
export class NoRecordingRoom extends SemanticError {
  constructor(readonly room: OutputRoom) {
    super('invalid_value');
    this.name = 'NoRecordingRoom';
  }
}

/**
 * Decision 084: a run's output limit grows by the size limits of the recordings it chose and its
 * suite has a path for. Returns the limit and what the run records.
 */
export function recordingRoom(
  outputBytes: number,
  paths: RecordingPaths | undefined,
  choice: RecordingChoice | undefined,
  allowedBytes: number,
): { outputBytes: number; recordings?: NonNullable<Run['recordings']> } {
  const names = chosenRecordings(choice);
  if (names.length === 0) return { outputBytes };
  const addedOutputBytes = recordingBytes(paths, choice);
  const needed = outputBytes + addedOutputBytes;
  if (needed > allowedBytes) throw new NoRecordingRoom({ neededBytes: needed, allowedBytes });
  const chosen = Object.fromEntries(names.map((name) => [name, true]));
  return { outputBytes: needed, recordings: { ...chosen, addedOutputBytes } };
}
