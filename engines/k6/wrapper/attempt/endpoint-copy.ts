import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { ENDPOINT_RECORDING_BYTES, ENDPOINT_RECORDING_WINDOWS, endpointRecordingText } from '@beetle/contracts/k6-live';
import type { EndpointRecording } from '@beetle/contracts/k6-live';
import type { EngineResult } from '@beetle/contracts';
import type { Artifacts } from '../artifact-custody/index.js';
import type { ArchiveEvidence } from './archive/index.js';
import type { OutputReservation } from './reservation.js';

const compress = promisify(gzip);
const summaryReserve = 1_048_576;
/** Below this the lines would say little; the chart then ends with the history, as it says. */
const leastBytes = 4096;

/** Gzipped within the allowance, with fewer windows where all do not fit. */
async function fitted(recording: EndpointRecording, allowance: number): Promise<Uint8Array | undefined> {
  for (let limit = ENDPOINT_RECORDING_BYTES; limit >= leastBytes; limit = Math.floor(limit / 2)) {
    const text = endpointRecordingText(recording, limit);
    if (text === null) return undefined;
    const content = await compress(text);
    if (content.byteLength <= allowance) return content;
  }
  return undefined;
}

/**
 * The copy goes into what the small files left of their own reservations, so no run's history gets less room for it.
 * `written` is everything collected before it. A copy that cannot be made is left out: it never costs a run its result.
 */
export async function endpointCopyArtifact(
  artifacts: Pick<Artifacts, 'endpointChart'>,
  history: ArchiveEvidence | null,
  reserved: OutputReservation,
  written: EngineResult['artifacts'],
): Promise<EngineResult['artifacts']> {
  if (!history?.endpoints || history.endpoints.windows > ENDPOINT_RECORDING_WINDOWS) return [];
  const { numeric, warnings, diagnostics, nativeLog, reports, target } = reserved;
  const small = summaryReserve + numeric + warnings + diagnostics + nativeLog + reports + target;
  const allowance = small - (written.reduce((sum, artifact) => sum + artifact.bytes, 0) - history.bytes);
  const content = await fitted(history.endpoints, allowance).catch(() => undefined);
  const copy = content && (await artifacts.endpointChart(content, allowance));
  return copy ? [copy] : [];
}
