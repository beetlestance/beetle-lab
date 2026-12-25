/**
 * Profiles a run records from the service under test (decision 084). The suite names the paths, the
 * run chooses which to make, and each is stored as one run file with its own size limit.
 */
export { IP_ADDRESS, isOwnMachine, mappedAddress, snapshotRefusal, targetHost } from './own-machine.js';

/** The recordings made during the load; they cost the service something and Lab summarizes them. */
export const PROFILE_NAMES = ['cpuProfile', 'memoryProfile'] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];
/** A heap snapshot is taken after the load, holds the service's data and is never opened by Lab. */
export const RECORDING_NAMES = [...PROFILE_NAMES, 'heapSnapshot'] as const;
export type RecordingName = (typeof RECORDING_NAMES)[number];
const MiB = 1_048_576;

export const RECORDINGS = Object.freeze({
  cpuProfile: Object.freeze({
    pathKey: 'cpuProfilePath',
    kind: 'cpu-profile',
    file: 'cpu-profile.cpuprofile',
    maximumBytes: 8 * MiB,
    /** Sent with the start call. */
    sampling: Object.freeze({ samplingIntervalMicros: 10_000 }),
  }),
  memoryProfile: Object.freeze({
    pathKey: 'memoryProfilePath',
    kind: 'memory-profile',
    file: 'memory-profile.heapprofile',
    maximumBytes: 4 * MiB,
    sampling: Object.freeze({ samplingIntervalBytes: 32_768 }),
  }),
  heapSnapshot: Object.freeze({
    pathKey: 'heapSnapshotPath',
    kind: 'heap-snapshot',
    file: 'heap-snapshot.heapsnapshot.gz',
    /** Compressed; a heap of 70 to 100 MiB fits. */
    maximumBytes: 32 * MiB,
    sampling: Object.freeze({}),
  }),
} as const);

/** Go's profiles are gzipped `profile.proto`; V8's are JSON. They are stored under their own kind. */
export const PPROF = Object.freeze({
  cpuProfile: Object.freeze({ kind: 'cpu-profile-pprof', file: 'cpu-profile.pb.gz' }),
  memoryProfile: Object.freeze({ kind: 'memory-profile-pprof', file: 'memory-profile.pb.gz' }),
} as const);
export type ProfileFormat = 'v8' | 'pprof';

/** JSON never starts with these two bytes, so nobody has to say which runtime the service is. */
export const isGzip = (content: Uint8Array): boolean => content[0] === 0x1f && content[1] === 0x8b;

/** The run file a recording is stored as, told from its first bytes. A snapshot has one form. */
export function recordingFile(name: RecordingName, content: Uint8Array): { kind: string; file: string } {
  return name !== 'heapSnapshot' && isGzip(content) ? PPROF[name] : RECORDINGS[name];
}

/** The format of a stored file of this kind. */
export function recordingFormat(kind: string): ProfileFormat {
  return Object.values(PPROF).some((item) => item.kind === kind) ? 'pprof' : 'v8';
}

/** Every kind a recording can be stored as. */
export function recordingKinds(name: RecordingName): readonly string[] {
  return name === 'heapSnapshot' ? [RECORDINGS[name].kind] : [RECORDINGS[name].kind, PPROF[name].kind];
}

/** The run file that says what became of each recording. */
export const RECORDINGS_REPORT = Object.freeze({ kind: 'recordings', file: 'recordings.json', maximumBytes: 4096 });

export const RECORDING_REASONS = [
  'not_configured',
  'not_offered',
  'busy',
  'refused',
  'unreachable',
  'timeout',
  'too_large',
  'empty',
  'no_time',
  'cancelled',
] as const;
export type RecordingReason = (typeof RECORDING_REASONS)[number];

export interface RecordingOutcome {
  readonly name: RecordingName;
  readonly status: 'recorded' | 'missing';
  readonly reason: RecordingReason | null;
  readonly bytes: number | null;
}
export interface RecordingsReport {
  readonly format: 'beetle-recordings';
  readonly version: 1;
  /** `pprof` when a recorded profile is one. */
  readonly profileFormat: ProfileFormat;
  readonly recordings: readonly RecordingOutcome[];
}

export type RecordingChoice = Readonly<Partial<Record<RecordingName, boolean>>>;
export type RecordingPaths = Readonly<Partial<Record<(typeof RECORDINGS)[RecordingName]['pathKey'], string>>>;

export function chosenRecordings(choice: RecordingChoice | undefined): readonly RecordingName[] {
  return RECORDING_NAMES.filter((name) => choice?.[name] === true);
}

/** Output space a run needs for the recordings it chose and its suite has a path for. */
export function recordingBytes(paths: RecordingPaths | undefined, choice: RecordingChoice | undefined): number {
  return chosenRecordings(choice)
    .filter((name) => paths?.[RECORDINGS[name].pathKey] !== undefined)
    .reduce((sum, name) => sum + RECORDINGS[name].maximumBytes, 0);
}

function outcome(value: unknown): RecordingOutcome | null {
  const item = value as Partial<RecordingOutcome> | null;
  if (!item || !RECORDING_NAMES.includes(item.name as RecordingName)) return null;
  const recorded = item.status === 'recorded';
  if (!recorded && !RECORDING_REASONS.includes(item.reason as RecordingReason)) return null;
  return {
    name: item.name as RecordingName,
    status: recorded ? 'recorded' : 'missing',
    reason: recorded ? null : (item.reason as RecordingReason),
    bytes: recorded && Number.isSafeInteger(item.bytes) ? item.bytes! : null,
  };
}

/** The report file as read back; null when it is not one. Only the closed values survive. */
export function decodeRecordingsReport(bytes: Uint8Array): RecordingsReport | null {
  if (bytes.byteLength > RECORDINGS_REPORT.maximumBytes) return null;
  let value: Partial<RecordingsReport> | null;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Partial<RecordingsReport> | null;
  } catch {
    return null;
  }
  if (value?.format !== 'beetle-recordings' || value.version !== 1 || !Array.isArray(value.recordings)) return null;
  const recordings = value.recordings.slice(0, RECORDING_NAMES.length).map(outcome);
  if (recordings.some((item) => item === null)) return null;
  const profileFormat = value.profileFormat === 'pprof' ? 'pprof' : 'v8';
  return { format: 'beetle-recordings', version: 1, profileFormat, recordings: recordings as RecordingOutcome[] };
}
