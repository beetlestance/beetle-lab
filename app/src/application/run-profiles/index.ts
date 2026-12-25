import {
  chosenRecordings,
  decodeRecordingsReport,
  recordingFormat,
  recordingKinds,
  RECORDING_NAMES,
  RECORDINGS,
  RECORDINGS_REPORT,
} from '@beetle/contracts/recordings';
import type { ProfileName, RecordingName, RecordingsReport } from '@beetle/contracts/recordings';
import { API_MAXIMUM_JSON_BYTES, validateApi } from '@beetle/contracts/api';
import type { RunArtifactPage, RunProfiles } from '@beetle/contracts/api';
import type { RunArtifactsReader, RunAttemptReadKey } from '../../ports/run-artifacts.js';
import type { RunReader } from '../../ports/runs.js';
import type { ProfileSummarizer } from '../../ports/profiles.js';
import type { ProfileSummary } from '../../domain/profiles/index.js';

type Recording = RunProfiles['recordings'][number];
type Artifact = RunArtifactPage['items'][number];
export interface RunProfilesOptions {
  readonly runs: Pick<RunReader, 'getRun'>;
  readonly artifacts: RunArtifactsReader;
  readonly summarizer: ProfileSummarizer | undefined;
  /** The whole stored file, verified against its published size and digest. */
  readonly read: (key: RunAttemptReadKey, artifactId: string) => Promise<Uint8Array>;
}

/** The report and the recording files: a few of an attempt's files, read without a large page. */
async function published(options: RunProfilesOptions, key: RunAttemptReadKey): Promise<readonly Artifact[]> {
  const kinds = [RECORDINGS_REPORT.kind, ...RECORDING_NAMES.flatMap(recordingKinds)];
  return (await options.artifacts.listRunArtifacts({ ...key, limit: kinds.length, kinds })).items;
}

const missing = (name: RecordingName, reason: Recording['reason']): Recording => ({
  ...{ name, status: 'missing', reason },
  ...{ format: null, artifactId: null, bytes: null, summaryState: null, summary: null },
});

/** A file over its limit is never read into memory: the agent that sent it is not trusted for its size. */
async function summarized(options: RunProfilesOptions, key: RunAttemptReadKey, name: ProfileName, file: Artifact) {
  if (file.bytes > RECORDINGS[name].maximumBytes) return { state: 'limit' as const };
  if (!options.summarizer) return { state: 'unavailable' as const };
  return options.summarizer.summarize({
    kind: name,
    sha256: file.sha256,
    load: () => options.read(key, file.artifactId),
  });
}

/** The reply owns its arrays; the summary is kept and reused. */
function mutable({ functions, flame, ...summary }: ProfileSummary): NonNullable<Recording['summary']> {
  return {
    ...summary,
    functions: [...functions],
    flame: { functions: [...flame.functions], frames: [...flame.frames] },
  };
}

async function recorded(
  options: RunProfilesOptions,
  key: RunAttemptReadKey,
  name: RecordingName,
  file: Artifact,
): Promise<Recording> {
  const stored = {
    ...{ name, status: 'recorded' as const, reason: null, format: recordingFormat(file.kind) },
    ...{ artifactId: file.artifactId, bytes: file.bytes },
  };
  // A heap snapshot holds the service's data: it is a download and is never read here.
  if (name === 'heapSnapshot') {
    const { snapshot } = await options.artifacts.getRunArtifact({ ...key, artifactId: file.artifactId });
    return { ...stored, adminsOnly: snapshot?.adminsOnly !== false, summaryState: null, summary: null };
  }
  const result = await summarized(options, key, name, file);
  return { ...stored, summaryState: result.state, summary: result.state === 'ready' ? mutable(result.summary) : null };
}

async function report(
  options: RunProfilesOptions,
  key: RunAttemptReadKey,
  files: readonly Artifact[],
): Promise<RecordingsReport | null> {
  const file = files.find((item) => item.kind === RECORDINGS_REPORT.kind);
  if (!file || file.bytes > RECORDINGS_REPORT.maximumBytes) return null;
  return decodeRecordingsReport(await options.read(key, file.artifactId));
}

async function each(
  options: RunProfilesOptions,
  key: RunAttemptReadKey,
  chosen: readonly RecordingName[],
  files: readonly Artifact[],
): Promise<Recording[]> {
  const outcomes = (await report(options, key, files))?.recordings ?? [];
  const results: Recording[] = [];
  // One at a time: the chart worker reads one profile at a time.
  for (const name of chosen) {
    const file = files.find((item) => recordingKinds(name).includes(item.kind));
    const reason = outcomes.find((item) => item.name === name)?.reason ?? 'not_collected';
    results.push(file ? await recorded(options, key, name, file) : missing(name, reason));
  }
  return results;
}
/** Room left under the client's cap for what the server adds around the JSON. */
const REPLY_BYTES = API_MAXIMUM_JSON_BYTES - 4096;
const encodedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * Names are the target's text, and unusual ones encode to several bytes a character. A reply over
 * the client's cap would take the downloads with it, so flame graphs go first, the largest before
 * the other. The ranked functions of two summaries always fit.
 */
function fitting(reply: RunProfiles): RunProfiles {
  const graphs = reply.recordings.flatMap(({ summary }) =>
    summary?.flame ? [{ summary, bytes: encodedBytes(summary.flame) }] : [],
  );
  let size = encodedBytes(reply);
  for (const { summary, bytes } of graphs.sort((a, b) => b.bytes - a.bytes)) {
    if (size <= REPLY_BYTES) break;
    delete summary.flame;
    size -= bytes;
  }
  return reply;
}

/**
 * What became of each recording the run chose (decision 084). Nothing is listed for a run that
 * chose none, or one that has not published its files yet.
 */
export async function runProfiles(options: RunProfilesOptions, key: RunAttemptReadKey): Promise<RunProfiles> {
  const run = await options.runs.getRun({ id: key.id, scope: key.scope });
  const chosen = chosenRecordings(run.recordings);
  const reply: RunProfiles = { scope: key.scope, runId: key.id, attemptId: key.attemptId, recordings: [] };
  if (chosen.length === 0) return reply;
  const files = await published(options, key);
  const ended = ['finished', 'cancelled', 'errored'].includes(run.state);
  if (files.length === 0 && !ended) return reply;
  reply.recordings.push(...(await each(options, key, chosen, files)));
  const checked = validateApi('RunProfiles', fitting(reply));
  if (!checked.ok) throw new Error('Invalid run profiles');
  return checked.value;
}
